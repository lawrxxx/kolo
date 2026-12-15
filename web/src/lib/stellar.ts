// Browser-side Stellar access: sessions (passkey smart account or demo key),
// typed Vaultline calls, and error decoding. Imported only by client components.
import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  contract,
  rpc,
} from "@stellar/stellar-sdk";
import { VAULTLINE_ERRORS, config } from "./config";

export const server = new rpc.Server(config.rpcUrl);

// ---------- Types mirrored from the contract ----------

export type VaultView = {
  id: bigint;
  owner: string;
  beneficiary: string;
  token: string;
  name: string;
  target_amount: bigint;
  principal_deposited: bigint;
  yield_shares: bigint;
  advance_drawn: bigint;
  unlock_timestamp: bigint;
  is_settled: boolean;
  current_value: bigint;
  accrued_yield: bigint;
  available_advance_cap: bigint;
  net_repayment_due: bigint;
};

export type Session =
  | { kind: "demo"; address: string; secret: string }
  | { kind: "passkey"; address: string; credentialId?: string };

export type TxOutcome = { hash: string; returnValue?: unknown };

export class ContractCallError extends Error {
  constructor(
    message: string,
    public code: number | null,
    public errorName: string | null,
    public hash?: string,
  ) {
    super(message);
  }
}

/** Pulls `Error(Contract, #N)` out of any simulation or submission failure. */
export function decodeError(e: unknown, hash?: string): ContractCallError {
  if (e instanceof ContractCallError) return e;
  const raw =
    typeof e === "string"
      ? e
      : e instanceof Error
        ? e.message
        : JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  const m = raw.match(/Error\(Contract, #(\d+)\)/) ?? raw.match(/"contract"\s*:\s*(\d+)/);
  const code = m ? Number(m[1]) : null;
  const name = code != null ? (VAULTLINE_ERRORS[code] ?? `Contract error #${code}`) : null;
  const friendly = name
    ? `${name} (Error(Contract, #${code}))`
    : raw.length > 280
      ? raw.slice(0, 280) + "…"
      : raw;
  return new ContractCallError(friendly, code, name, hash);
}

// ---------- Contract clients ----------

const clientCache = new Map<string, Promise<contract.Client>>();

function getClient(contractId: string, session?: Session): Promise<contract.Client> {
  const publicKey = session?.kind === "demo" ? session.address : config.relayerPublicKey;
  const key = `${contractId}:${session?.kind ?? "read"}:${session?.address ?? ""}`;
  if (!clientCache.has(key)) {
    const opts: contract.ClientOptions = {
      contractId,
      networkPassphrase: config.passphrase,
      rpcUrl: config.rpcUrl,
      publicKey,
    };
    if (session?.kind === "demo") {
      const kp = Keypair.fromSecret(session.secret);
      Object.assign(opts, contract.basicNodeSigner(kp, config.passphrase));
    }
    const p = contract.Client.from(opts);
    p.catch(() => clientCache.delete(key));
    clientCache.set(key, p);
  }
  return clientCache.get(key)!;
}

type AnyFn = (args?: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>;

async function assemble(contractId: string, method: string, args: Record<string, unknown>, session?: Session) {
  const client = await getClient(contractId, session);
  const fn = (client as unknown as Record<string, AnyFn>)[method];
  if (!fn) throw new Error(`Unknown contract method ${method}`);
  const tx = await fn(args);
  const sim = tx.simulation;
  if (sim && rpc.Api.isSimulationError(sim)) throw decodeError(sim.error);
  return tx;
}

/** Read-only call (simulation only). */
export async function readContract<T>(contractId: string, method: string, args: Record<string, unknown> = {}) {
  const tx = await assemble(contractId, method, args);
  return tx.result as T;
}

/** Signs and submits a state-changing call with whichever account is signed in. */
export async function invoke(
  session: Session,
  contractId: string,
  method: string,
  args: Record<string, unknown>,
): Promise<TxOutcome> {
  const tx = await assemble(contractId, method, args, session);
  if (session.kind === "demo") {
    try {
      const sent = await tx.signAndSend();
      const hash = sent.sendTransactionResponse?.hash ?? "";
      const res = sent.getTransactionResponse;
      if (res && res.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw decodeError(res, hash);
      return { hash, returnValue: sent.result };
    } catch (e) {
      throw decodeError(e);
    }
  }
  const kit = await getKit();
  const out = await kit.signAndSubmit(tx);
  if (!out.success) throw decodeError(out.error ?? out, (out as { hash?: string }).hash);
  return { hash: out.hash ?? "", returnValue: tx.result };
}

// ---------- Vaultline API ----------

export const vaultline = {
  getVault: (id: bigint) => readContract<VaultView>(config.vaultlineId, "get_vault", { vault_id: id }),
  getUserVaults: (owner: string) =>
    readContract<bigint[]>(config.vaultlineId, "get_user_vaults", { owner }),
  createVault: (
    s: Session,
    p: { beneficiary: string; name: string; target: bigint; unlockAt: bigint },
  ) =>
    invoke(s, config.vaultlineId, "create_vault", {
      owner: s.address,
      beneficiary: p.beneficiary,
      token: config.usdcId,
      name: p.name,
      target_amount: p.target,
      unlock_timestamp: p.unlockAt,
    }),
  deposit: (s: Session, id: bigint, amount: bigint) =>
    invoke(s, config.vaultlineId, "deposit", { vault_id: id, amount }),
  drawAdvance: (s: Session, id: bigint, amount: bigint) =>
    invoke(s, config.vaultlineId, "draw_advance", { vault_id: id, amount }),
  repayAdvance: (s: Session, id: bigint, maxCash: bigint) =>
    invoke(s, config.vaultlineId, "repay_advance", { vault_id: id, max_cash_amount: maxCash }),
  unlock: (s: Session, id: bigint) => invoke(s, config.vaultlineId, "unlock_and_disburse", { vault_id: id }),
  /** Simulates an over-cap draw: the contract itself rejects it. */
  async probeDraw(s: Session, id: bigint, amount: bigint): Promise<ContractCallError | null> {
    try {
      await assemble(config.vaultlineId, "draw_advance", { vault_id: id, amount }, s);
      return null;
    } catch (e) {
      return decodeError(e);
    }
  },
};

export async function usdcBalance(address: string): Promise<bigint> {
  try {
    return await readContract<bigint>(config.usdcId, "balance", { id: address });
  } catch {
    return 0n; // no trustline yet
  }
}

// ---------- Demo (Ed25519) account ----------

const DEMO_KEY = "vaultline.demo.secret";

const SIGNED_OUT = "vaultline.demo.signedOut";

export function loadDemoSession(includeSignedOut = false): Session | null {
  if (!includeSignedOut && localStorage.getItem(SIGNED_OUT)) return null;
  const secret = localStorage.getItem(DEMO_KEY);
  if (!secret) return null;
  return { kind: "demo", secret, address: Keypair.fromSecret(secret).publicKey() };
}

/** Creates (or restores) a browser-held key, funds it with Friendbot and adds the USDC trustline. */
export async function createDemoSession(onStep?: (s: string) => void, fresh = false): Promise<Session> {
  const existing = fresh ? null : loadDemoSession(true);
  localStorage.removeItem(SIGNED_OUT);
  const kp = existing ? Keypair.fromSecret((existing as { secret: string }).secret) : Keypair.random();
  localStorage.setItem(DEMO_KEY, kp.secret());
  try {
    await server.getAccount(kp.publicKey());
  } catch {
    onStep?.("Funding test account with Friendbot…");
    const r = await fetch(`${config.friendbot}/?addr=${kp.publicKey()}`);
    if (!r.ok && !(await r.text()).includes("AlreadyExist")) throw new Error("Friendbot is unavailable. Try again.");
  }
  onStep?.("Adding the Test USDC trustline…");
  await ensureTrustline(kp);
  return { kind: "demo", secret: kp.secret(), address: kp.publicKey() };
}

async function ensureTrustline(kp: Keypair) {
  const has = await readContract<bigint>(config.usdcId, "balance", { id: kp.publicKey() })
    .then(() => true)
    .catch(() => false);
  if (has) return;
  const account = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: config.passphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset("USDC", config.usdcIssuer) }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("Could not add the USDC trustline");
  await server.pollTransaction(sent.hash);
}

/** Signs out but keeps the key, so the same demo account (and its vaults) can be resumed. */
export function signOutDemo() {
  localStorage.setItem(SIGNED_OUT, "1");
}

export const hasStoredDemoAccount = () => Boolean(localStorage.getItem(DEMO_KEY));

// ---------- Passkey smart account (smart-account-kit) ----------

type Kit = import("smart-account-kit").SmartAccountKit;
let kitPromise: Promise<Kit> | null = null;

export function getKit(): Promise<Kit> {
  if (!kitPromise) {
    kitPromise = (async () => {
      const { SmartAccountKit, IndexedDBStorage } = await import("smart-account-kit");
      return new SmartAccountKit({
        rpcUrl: config.rpcUrl,
        networkPassphrase: config.passphrase,
        accountWasmHash: config.accountWasmHash,
        webauthnVerifierAddress: config.webauthnVerifier,
        relayerUrl: `${window.location.origin}/api/sponsor`,
        storage: new IndexedDBStorage(),
        rpName: "Vaultline",
        indexerUrl: false,
      });
    })();
  }
  return kitPromise;
}

export const passkeySupported = () =>
  typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined";

export async function createPasskeySession(name: string): Promise<Session> {
  const kit = await getKit();
  const res = await kit.createWallet("Vaultline", name || "Vaultline member", { autoSubmit: true });
  if (res.submitResult && !res.submitResult.success) {
    throw new Error(res.submitResult.error?.message ?? "Wallet deployment failed");
  }
  return { kind: "passkey", address: res.contractId, credentialId: res.credentialId };
}

export async function restorePasskeySession(prompt = false): Promise<Session | null> {
  const kit = await getKit();
  const r = await kit.connectWallet(prompt ? { prompt: true } : undefined);
  if (!r) return null;
  return { kind: "passkey", address: r.contractId, credentialId: r.credentialId };
}

export async function signOutPasskey() {
  if (!kitPromise) return;
  const kit = await kitPromise;
  await kit.disconnect();
}

// ---------- Server helpers ----------

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.success === false) throw decodeError(data.error ?? `Request failed (${r.status})`);
  return data as T;
}

export const requestFaucet = (address: string) => post<{ hash: string }>("/api/faucet", { address });
export const requestDemoYield = (vaultId: bigint) =>
  post<{ hash: string }>("/api/demo-yield", { vaultId: vaultId.toString() });
