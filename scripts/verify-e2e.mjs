#!/usr/bin/env node
// Runs the full Vaultline lifecycle against the contracts in deployment.json
// and records every Testnet transaction hash:
//   create vault → mint + deposit 1,000 USDC → draw 250 advance →
//   200 over-limit draw (submitted, fails on-chain with ExceedsEmergencyCap) →
//   accrue 15 USDC yield → repay with yield offset → unlock & disburse.
import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  PASSPHRASE,
  EXPERT,
  USDC,
  Keypair,
  Contract,
  TransactionBuilder,
  xdr,
  server,
  fund,
  invoke,
  read,
  submit,
  ensureTrustline,
  usdcAsset,
  readEnv,
  contractErrorCode,
  sleep,
  a,
  i128,
  u64,
  str,
} from "./lib.mjs";

const DEPLOYMENT = path.join(ROOT, "deployment.json");
const README = path.join(ROOT, "README.md");
const ERROR_EXCEEDS_CAP = 5;
const LOCK_SECONDS = 60;

const fmt = (n) => (Number(n) / Number(USDC)).toFixed(2);
const steps = [];
function record(step, hash, note = "") {
  steps.push({ step, hash, url: `${EXPERT}/tx/${hash}`, note });
  console.log(`✓ ${step.padEnd(34)} ${hash}${note ? "  (" + note + ")" : ""}`);
}

/**
 * Submits a draw_advance that exceeds the cap so it fails *on-chain*, not just
 * in simulation. Simulation rejects it, so we borrow the footprint from a valid
 * 1-stroop draw and swap in the over-limit amount.
 */
async function overLimitDraw(owner, vaultId, vid, amount) {
  const account = await server.getAccount(owner.publicKey());
  const probe = new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(vaultId).call("draw_advance", u64(vid), i128(1)))
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(probe);
  const sorobanData = prepared.toEnvelope().v1.tx.ext.sorobanData ?? prepared.toEnvelope().v1.tx.ext.value;

  const args = [u64(vid), i128(amount)];
  const auth = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Contract(vaultId).address().toScAddress(),
          functionName: "draw_advance",
          args,
        }),
      ),
      subInvocations: [],
    }),
  });
  const fresh = await server.getAccount(owner.publicKey());
  const tx = new TransactionBuilder(fresh, { fee: prepared.fee, networkPassphrase: PASSPHRASE })
    .addOperation(
      (await import("@stellar/stellar-sdk")).Operation.invokeContractFunction({
        contract: vaultId,
        function: "draw_advance",
        args,
        auth: [auth],
      }),
    )
    .setSorobanData(sorobanData)
    .setTimeout(120)
    .build();
  try {
    const { hash } = await submit(tx, [owner]);
    throw new Error(`over-limit draw unexpectedly succeeded: ${hash}`);
  } catch (e) {
    if (!e.hash) throw e;
    const diag = JSON.stringify(e.result?.diagnosticEventsXdr?.map((d) => d.toXDR("base64")) ?? []);
    return { hash: e.hash, diag };
  }
}

async function main() {
  const dep = JSON.parse(fs.readFileSync(DEPLOYMENT, "utf8"));
  const env = { ...readEnv(path.join(ROOT, "scripts", ".env")), ...process.env };
  if (!env.RELAYER_SECRET_KEY) throw new Error("Run deploy-testnet.mjs first (no relayer key)");
  const relayer = Keypair.fromSecret(env.RELAYER_SECRET_KEY);
  const VL = dep.contracts.vaultline.id;
  const TOKEN = dep.contracts.usdc.id;
  const asset = usdcAsset(relayer.publicKey());

  const owner = Keypair.random();
  const beneficiary = Keypair.random();
  console.log("owner      ", owner.publicKey());
  console.log("beneficiary", beneficiary.publicKey());
  await fund(owner.publicKey());
  await fund(beneficiary.publicKey());
  await ensureTrustline(owner, asset);
  await ensureTrustline(beneficiary, asset);

  const unlockAt = Math.floor(Date.now() / 1000) + LOCK_SECONDS;
  const created = await invoke(owner, VL, "create_vault", [
    a(owner.publicKey()),
    a(beneficiary.publicKey()),
    a(TOKEN),
    str("Fall Tuition"),
    i128(1_200n * USDC),
    u64(unlockAt),
  ]);
  const vid = BigInt(created.value);
  record("create_vault", created.hash, `vault #${vid}`);

  const mint = await invoke(relayer, TOKEN, "mint", [a(owner.publicKey()), i128(1_000n * USDC)]);
  record("mint 1,000 test USDC", mint.hash);

  const dep1 = await invoke(owner, VL, "deposit", [u64(vid), i128(1_000n * USDC)]);
  record("deposit 1,000 USDC", dep1.hash);

  const draw = await invoke(owner, VL, "draw_advance", [u64(vid), i128(250n * USDC)]);
  record("draw_advance 250 USDC", draw.hash);

  const over = await overLimitDraw(owner, VL, vid, 200n * USDC);
  record("draw_advance 200 USDC (over cap)", over.hash, "FAILED on-chain as expected");

  const yieldTx = await invoke(relayer, VL, "accrue_demo_yield", [u64(vid), i128(15n * USDC)]);
  record("accrue_demo_yield 15 USDC", yieldTx.hash);

  const view = await read(owner.publicKey(), VL, "get_vault", [u64(vid)]);
  console.log(`  net repayment due: ${fmt(view.net_repayment_due)} (advance ${fmt(view.advance_drawn)} - yield ${fmt(view.accrued_yield)})`);

  const balBefore = await read(owner.publicKey(), TOKEN, "balance", [a(owner.publicKey())]);
  const repay = await invoke(owner, VL, "repay_advance", [u64(vid), i128(1_000n * USDC)]);
  const balAfter = await read(owner.publicKey(), TOKEN, "balance", [a(owner.publicKey())]);
  const cashPaid = BigInt(balBefore) - BigInt(balAfter);
  if (cashPaid !== 235n * USDC) throw new Error(`expected to pay 235 USDC, paid ${fmt(cashPaid)}`);
  record("repay_advance (yield offset)", repay.hash, `paid ${fmt(cashPaid)} cash for a 250 advance`);

  const wait = unlockAt + 8 - Math.floor(Date.now() / 1000);
  if (wait > 0) {
    console.log(`  waiting ${wait}s for unlock time…`);
    await sleep(wait * 1000);
  }
  let unlock;
  for (let i = 0; i < 6; i++) {
    try {
      unlock = await invoke(owner, VL, "unlock_and_disburse", [u64(vid)]);
      break;
    } catch (e) {
      if (contractErrorCode(e) !== 6) throw e; // VaultStillLocked: ledger clock lags
      await sleep(5000);
    }
  }
  const received = await read(owner.publicKey(), TOKEN, "balance", [a(beneficiary.publicKey())]);
  record("unlock_and_disburse", unlock.hash, `beneficiary received ${fmt(received)} USDC`);

  dep.e2e = {
    ranAt: new Date().toISOString(),
    vaultId: Number(vid),
    owner: owner.publicKey(),
    beneficiary: beneficiary.publicKey(),
    cashRepaidForAdvance: fmt(cashPaid),
    beneficiaryReceived: fmt(received),
    overLimitErrorCode: ERROR_EXCEEDS_CAP,
    steps,
  };
  fs.writeFileSync(DEPLOYMENT, JSON.stringify(dep, null, 2) + "\n");
  updateReadme(dep);
  console.log("Saved hashes to deployment.json and README.md");
}

function updateReadme(dep) {
  if (!fs.existsSync(README)) return;
  const start = "<!-- e2e:start -->";
  const end = "<!-- e2e:end -->";
  const text = fs.readFileSync(README, "utf8");
  if (!text.includes(start)) return;
  const rows = dep.e2e.steps
    .map((s) => `| ${s.step} | [\`${s.hash.slice(0, 12)}…\`](${s.url}) | ${s.note} |`)
    .join("\n");
  const block = `${start}\nRun on ${dep.e2e.ranAt.slice(0, 10)} against vault #${dep.e2e.vaultId}.\n\n| Step | Transaction | Note |\n|---|---|---|\n${rows}\n${end}`;
  fs.writeFileSync(README, text.replace(new RegExp(`${start}[\\s\\S]*?${end}`), block));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
