import "server-only";
import {
  Address,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { config } from "./config";

export const server = new rpc.Server(config.rpcUrl);

export function relayerKeypair(): Keypair {
  const secret = process.env.RELAYER_SECRET_KEY;
  if (!secret) throw new Error("RELAYER_SECRET_KEY is not configured");
  return Keypair.fromSecret(secret);
}

const FEE = (Number(BASE_FEE) * 1000).toString();

async function waitFor(hash: string) {
  const res = await server.pollTransaction(hash, { attempts: 30, sleepStrategy: () => 1000 });
  if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    const diag = JSON.stringify(
      "diagnosticEventsXdr" in res ? res.diagnosticEventsXdr : res,
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    );
    throw new Error(`Transaction ${hash} ${res.status}: ${diag.slice(0, 2000)}`);
  }
  return res;
}

/** Builds, simulates, signs with the relayer and submits one Soroban operation. */
export async function relayOperation(op: xdr.Operation): Promise<{ hash: string }> {
  const kp = relayerKeypair();
  for (let attempt = 0; attempt < 3; attempt++) {
    const account = await server.getAccount(kp.publicKey());
    const tx = new TransactionBuilder(account, { fee: FEE, networkPassphrase: config.passphrase })
      .addOperation(op)
      .setTimeout(60)
      .build();
    const prepared = await server.prepareTransaction(tx);
    prepared.sign(kp);
    const sent = await server.sendTransaction(prepared);
    if (sent.status === "TRY_AGAIN_LATER" || (sent.status === "ERROR" && /txBadSeq/.test(JSON.stringify(sent)))) {
      await new Promise((r) => setTimeout(r, 1000 + attempt * 1000));
      continue;
    }
    if (sent.status === "ERROR") throw new Error(`Submission rejected: ${JSON.stringify(sent.errorResult)}`);
    await waitFor(sent.hash);
    return { hash: sent.hash };
  }
  throw new Error("Relayer is busy; try again");
}

/** Fee-bumps an already signed inner transaction. */
export async function relayFeeBump(innerXdr: string): Promise<{ hash: string }> {
  const kp = relayerKeypair();
  const inner = TransactionBuilder.fromXDR(innerXdr, config.passphrase);
  if (inner instanceof FeeBumpTransaction) throw new Error("Already fee-bumped");
  assertAllowedTransaction(inner);
  const bump = TransactionBuilder.buildFeeBumpTransaction(kp, FEE, inner, config.passphrase);
  bump.sign(kp);
  const sent = await server.sendTransaction(bump);
  if (sent.status === "ERROR") throw new Error(`Submission rejected: ${JSON.stringify(sent.errorResult)}`);
  await waitFor(sent.hash);
  return { hash: sent.hash };
}

const allowedContracts = () => new Set([config.vaultlineId, config.usdcId, config.adapterId].filter(Boolean));

/**
 * The relayer only pays for calls into the Vaultline contracts and for
 * deploying passkey smart accounts from the known OpenZeppelin WASM.
 */
export function assertAllowedHostFunction(func: xdr.HostFunction) {
  // SDK 17 XDR values serialize to JSON with Stellar-native strings.
  const f = JSON.parse(JSON.stringify(func, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  const target: string | undefined = f?.invoke_contract?.contract_address;
  if (target) {
    if (!allowedContracts().has(target)) throw new Error(`Relayer does not sponsor calls to ${target}`);
    return;
  }
  const wasm: string | undefined = f?.create_contract_v2?.executable?.wasm ?? f?.create_contract?.executable?.wasm;
  if (wasm && wasm.toLowerCase() === config.accountWasmHash) return;
  throw new Error("Relayer only sponsors Vaultline calls and passkey wallet deployment");
}

function assertAllowedTransaction(tx: Transaction) {
  for (const op of tx.operations) {
    if (op.type !== "invokeHostFunction") throw new Error("Only Soroban calls can be sponsored");
    assertAllowedHostFunction(op.func);
  }
}

export function sponsorHostFunction(funcXdr: string, authXdrs: string[]) {
  const func = xdr.HostFunction.fromXDR(funcXdr, "base64");
  assertAllowedHostFunction(func);
  const auth = authXdrs.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
  return relayOperation(Operation.invokeHostFunction({ func, auth }));
}

export function isValidAddress(a: string) {
  return StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);
}

export function callOp(contractId: string, method: string, ...args: xdr.ScVal[]) {
  return new Contract(contractId).call(method, ...args);
}

export const scAddress = (a: string) => new Address(a).toScVal();
export const scI128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
export const scU64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
