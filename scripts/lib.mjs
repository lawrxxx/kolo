// Shared helpers for the Vaultline testnet scripts.
import {
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  Address,
} from "@stellar/stellar-sdk";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
export const FRIENDBOT = "https://friendbot.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const EXPERT = "https://stellar.expert/explorer/testnet";
export const USDC = 10_000_000n; // 7 decimals

export const server = new rpc.Server(RPC_URL);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal .env reader/writer so the scripts need no extra dependencies. */
export function readEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return out;
}

export function writeEnv(file, vars, header = "") {
  const body = Object.entries(vars)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  fs.writeFileSync(file, (header ? header + "\n" : "") + body + "\n");
}

export async function fund(publicKey) {
  try {
    await server.getAccount(publicKey);
    return false; // already exists
  } catch {
    /* not found: fund it */
  }
  for (let i = 0; i < 4; i++) {
    const res = await fetch(`${FRIENDBOT}/?addr=${publicKey}`);
    if (res.ok) return true;
    const body = await res.text();
    if (body.includes("createAccountAlreadyExist")) return false;
    await sleep(1500 * (i + 1));
  }
  throw new Error(`Friendbot could not fund ${publicKey}`);
}

export async function waitFor(hash) {
  for (let i = 0; i < 60; i++) {
    const r = await server.getTransaction(hash);
    if (r.status === "SUCCESS") return r;
    if (r.status === "FAILED") {
      const err = new Error(`Transaction ${hash} failed`);
      err.hash = hash;
      err.result = r;
      throw err;
    }
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for ${hash}`);
}

/** Signs and submits an already built transaction, returning {hash, result}. */
export async function submit(tx, signers) {
  for (const s of signers) tx.sign(s);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult?.toXDR("base64"))}`);
  }
  const res = await waitFor(sent.hash);
  return { hash: sent.hash, result: res };
}

/** Builds, simulates, signs and submits a single operation. */
export async function sendOp(source, op, extraSigners = []) {
  const account = await server.getAccount(source.publicKey());
  let tx = new TransactionBuilder(account, { fee: (BigInt(BASE_FEE) * 100n).toString(), networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const isSoroban = ["invokeHostFunction", "extendFootprintTtl", "restoreFootprint"].includes(
    tx.operations[0].type,
  );
  if (isSoroban) tx = await server.prepareTransaction(tx);
  const { hash, result } = await submit(tx, [source, ...extraSigners]);
  const value = result.returnValue ? scValToNative(result.returnValue) : undefined;
  return { hash, value };
}

/** Invokes a contract function with `source` as signer and fee payer. */
export function invoke(source, contractId, method, args = []) {
  return sendOp(source, new Contract(contractId).call(method, ...args));
}

/** Read-only call via simulation. */
export async function read(sourcePub, contractId, method, args = []) {
  const account = await server.getAccount(sourcePub);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

export const a = (addr) => new Address(addr).toScVal();
export const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
export const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
export const str = (s) => nativeToScVal(s, { type: "string" });

export function usdcAsset(issuer) {
  return new Asset("USDC", issuer);
}

export async function ensureTrustline(kp, asset) {
  const acct = await server.getAccount(kp.publicKey());
  // Horizon-free check: try the SAC balance read; changeTrust is idempotent anyway.
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(60)
    .build();
  return submit(tx, [kp]);
}

/** Decodes the Soroban contract error code from a failed transaction, if any. */
export function contractErrorCode(errLike) {
  const s = String(errLike?.message ?? errLike);
  const m = s.match(/Error\(Contract, #(\d+)\)/);
  return m ? Number(m[1]) : null;
}

export { Keypair, xdr, Operation, TransactionBuilder, BASE_FEE, Contract, Address, scValToNative, nativeToScVal, rpc };
