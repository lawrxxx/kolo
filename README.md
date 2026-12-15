# Vaultline

**Obligation vaults with an emergency self-advance, on Stellar.**

Vaultline lets someone set money aside for one large, known bill (next year's rent, a tuition payment, a quarterly tax bill, a planned surgery) and lock it until the day it is due. While it waits, the money earns yield. If an emergency hits first, the owner can draw an instant **Emergency Self-Advance** of up to **30% of their own locked principal**. There is no lender, no credit check and no liquidation. Yield earned on the whole deposit is applied to the advance before any cash is owed.

Built for **Stellar Hacks: Full Orbit**. Soroban contracts in Rust, a Next.js consumer app with passkey smart accounts and gasless transactions, all live on Stellar Testnet.

---

## What Vaultline does, and who it is for

**The problem.** Lump-sum obligations are where household budgets break. People who save for rent or tuition still get hit by a car repair or a medical bill two months before the due date. Today they choose between two bad options:

1. **Raid the fund.** The obligation is then underfunded, and the late fee or missed semester costs more than the emergency did.
2. **Borrow expensively.** Payday loans, overdrafts and credit cards charge 25–400% APR, often to people who are sitting on savings.

**The behavioural insight.** Earmarked money works because it is hard to touch ("mental accounting"). A plain savings account gives up that friction completely, and a hard lock gives up all flexibility. Vaultline keeps the earmark and the lock, but adds one bounded, pre-agreed exit: you can borrow from *yourself*, up to a fixed share, and the system steers you back to a full vault.

**The financial mechanism.**

| Step | What happens on-chain |
|---|---|
| Create | `create_vault` records the goal name, target, beneficiary (you, a landlord, a school) and unlock time. |
| Deposit | USDC moves from the owner into the yield strategy. The vault records principal and strategy shares. |
| Earn | Share value rises as the strategy earns. The vault's *Dollar Yield Shield* is `current_value − principal still in vault`. |
| Advance | `draw_advance` sends up to `30% × principal − already drawn` straight to the owner. |
| Repay | `repay_advance` first applies accrued yield to the advance, then pulls only the net remainder in cash. |
| Mature | `unlock_and_disburse` redeems every share and pays the beneficiary. Any unpaid advance is already in the owner's hands, so it is netted out. |

Example (this is exactly what `scripts/verify-e2e.mjs` runs on Testnet): deposit $1,000 → draw $250 → strategy earns $15 → repay costs **$235**, not $250 → vault is restored to $1,000 → at maturity the beneficiary receives $1,000.

---

## Architecture

```
┌──────────────────────── web/ (Next.js on Vercel) ────────────────────────┐
│  Passkey smart account (smart-account-kit, WebAuthn P-256, IndexedDB)    │
│  or one-click demo account (Ed25519 key in the browser)                  │
│                                                                          │
│  /api/sponsor     relayer: pays fees for passkey accounts ({func, auth}) │
│  /api/faucet      mints 1,000 Test USDC                                  │
│  /api/demo-yield  admin-only demo yield trigger                          │
└──────────────┬──────────────────────────────────────────┬────────────────┘
               │ Soroban RPC (stateless HTTP)             │
┌──────────────▼──────────────┐    shares     ┌───────────▼───────────────┐
│  VaultlineContract          │ ────────────► │  VaultlineYieldAdapter    │
│  vaults, 30% cap, yield     │ ◄──────────── │  ERC-4626-style shares    │
│  offset, maturity payout    │    assets     │  (DeFindex-shaped API)    │
└──────────────┬──────────────┘               └───────────┬───────────────┘
               └──────────── Test USDC (Stellar Asset Contract) ┘
```

### Contracts (`contracts/vaultline`)

- **`vaultline`**: `initialize`, `create_vault`, `deposit`, `draw_advance`, `repay_advance`, `unlock_and_disburse`, `get_vault` (returns `current_value`, `accrued_yield`, `available_advance_cap`, `net_repayment_due`), `get_user_vaults`, plus the demo-only `accrue_demo_yield(vault_id, amount)`.
- **`yield_adapter`**: implements the `YieldStrategy` interface: `deposit(from, amount) -> shares`, `withdraw(owner, to, shares) -> assets`, `withdraw_assets(owner, to, assets) -> shares`, `preview_assets(shares)`, `preview_shares_ceil(assets)`, `total_assets`, `total_shares`, and the admin-only `accrue_demo_yield(amount)`.

Both contracts use a `#[contracterror]` enum, `#[contractevent]` structured events (`vault_created`, `deposited`, `advance_drawn`, `advance_repaid`, `yield_accrued`, `disbursed`) and checked arithmetic (`checked_mul`/`checked_div`/`checked_add`/`checked_sub`, with release builds keeping `overflow-checks = true`). Persistent entries extend their TTL on every touch.

> **Note on the spec.** `withdraw` takes an explicit `owner`, because Soroban has no implicit `msg.sender`: the share owner has to be named and authorized. Values are `i128` (7-decimal USDC), not 256-bit; `i128` holds 1.7 × 10³¹ dollars, and every operation on it is checked.

### Security invariants

1. **The advance can never exceed 30% of deposited principal.** `draw_advance` rejects `amount <= 0` and `amount > principal × 30 / 100 − advance_drawn` with `ExceedsEmergencyCap` (`Error(Contract, #5)`). The cap is cumulative, so repeated draws cannot add up past it.
2. **Same-currency self-collateral means no oracle and no liquidation.** The advance is paid out of the borrower's own USDC, in USDC. Collateral and debt are the same asset, so there is no price feed to manipulate and no liquidation threshold to cross. The worst case is that the owner never repays, and then the beneficiary simply receives 70%+ of the principal at maturity. Nobody else's funds are at risk.
3. **Funds leave only to the owner (advance) or the named beneficiary (maturity).** Every state change requires `owner.require_auth()`. The beneficiary is fixed at creation.
4. **No early exit.** `unlock_and_disburse` fails with `VaultStillLocked` until `ledger.timestamp() >= unlock_timestamp`, and a settled vault rejects all further calls with `VaultSettled`.
5. **Rounding favours the pool.** Withdrawals by asset amount burn shares rounded *up*, so no vault can extract value from another.
6. **Yield is isolated per vault for the demo.** `accrue_demo_yield` on Vaultline deposits new tokens into the strategy *for one vault*, minting shares to that vault only.

### Demo yield vs. the live DeFindex / Blend design: disclosure

Stellar Testnet has no live Blend or DeFindex market for a freshly issued test USDC, and judges cannot wait 90 days. So `VaultlineYieldAdapter` is a real ERC-4626-style share vault whose yield comes from an **admin-only `accrue_demo_yield` trigger**. The trigger moves real Test USDC into the pool, and every number in the UI is computed on-chain from share prices.

In production the adapter is replaced by a thin wrapper over a DeFindex vault (`deposit`/`withdraw`/share accounting have the same shape), which allocates to Blend lending pools. `VaultlineContract` only talks to the `YieldStrategy` interface, so no Vaultline logic changes. The demo trigger is labelled as such in the UI ("Judge demo controls").

### Web app (`web/`)

- **Next.js App Router, TypeScript, Tailwind CSS v4, shadcn/ui-style components (Radix), lucide-react, `@stellar/stellar-sdk` 17, `smart-account-kit`.**
- **Passkey onboarding**: `smart-account-kit` deploys an OpenZeppelin smart account (stellar-accounts v0.8.0 WASM) controlled by a WebAuthn P-256 passkey. Credentials persist in IndexedDB. Transactions are signed with the passkey and submitted through **`/api/sponsor`**, a `smart-account-kit`-compatible relayer that only sponsors calls to the Vaultline, adapter and USDC contracts, plus deployments of the known smart-account WASM. Users need zero XLM.
- **One-click demo account** for headless or automated browsers without WebAuthn: an Ed25519 key kept in `localStorage`, funded by Friendbot, given a USDC trustline and 1,000 Test USDC.
- **Views**: header with account pill, balance and faucet; create-vault modal (including a **60-second judge quick-unlock**); vault workspace with *Protected Vault Balance*, *Target Goal Progress*, *Dollar Yield Shield* and *Unlock countdown*; deposit; Emergency Self-Advance slider; **"Test Over-Limit Guardrail (Attempt 45% Draw)"**, which shows the contract's own `ExceedsEmergencyCap` error; repay & yield offset breakdown; maturity payout; judge demo controls; a live on-chain activity feed with Stellar Expert links; and an **On-Chain Proof** drawer with contract IDs, raw `get_vault` state and every invocation.
- **Vercel-ready**: API routes are stateless serverless functions (RPC over HTTP, no filesystem writes). The only server secret is `RELAYER_SECRET_KEY`.

---

## Verified Stellar Testnet deployment

| Contract | ID |
|---|---|
| VaultlineContract | [`CDVGJUXFFMNHRRF67DAFDHTPDXTHELZWP2IVM2LSUTBFAGZKREL2YOLS`](https://stellar.expert/explorer/testnet/contract/CDVGJUXFFMNHRRF67DAFDHTPDXTHELZWP2IVM2LSUTBFAGZKREL2YOLS) |
| VaultlineYieldAdapter | [`CBVHL5TPIB7R7JUUWWX226CUZVFYRNVCUWQGMAREAUWUGIZSXR3MY2TX`](https://stellar.expert/explorer/testnet/contract/CBVHL5TPIB7R7JUUWWX226CUZVFYRNVCUWQGMAREAUWUGIZSXR3MY2TX) |
| Test USDC (SAC) | [`CBW2JNJB2YEWTS6VAV3NJQ2OTLPNZNUUHHGJPBBAKBCWABELL46ONZVL`](https://stellar.expert/explorer/testnet/contract/CBW2JNJB2YEWTS6VAV3NJQ2OTLPNZNUUHHGJPBBAKBCWABELL46ONZVL) |

All IDs, WASM hashes and deploy transactions are in [`deployment.json`](deployment.json).

### End-to-end lifecycle on Testnet

Produced by `node scripts/verify-e2e.mjs`. The over-limit draw is **submitted as a real transaction** (with a footprint borrowed from a valid draw) so the rejection is recorded on-chain, not just in simulation.

<!-- e2e:start -->
Run on 2026-12-15 against vault #6.

| Step | Transaction | Note |
|---|---|---|
| create_vault | [`cab56cf8730b…`](https://stellar.expert/explorer/testnet/tx/cab56cf8730b11c15df4723dbeb72c036b2a7c131afc9fc609730ee499797956) | vault #6 |
| mint 1,000 test USDC | [`41d54469d596…`](https://stellar.expert/explorer/testnet/tx/41d54469d596312df6670091b9a1d51fefc7010c238717dbb153e7bc70b60dfd) |  |
| deposit 1,000 USDC | [`291fc148ad66…`](https://stellar.expert/explorer/testnet/tx/291fc148ad66260cc9bb02bcd8839080aade66bb6331c48c28907a46bc3ed090) |  |
| draw_advance 250 USDC | [`6ea7e01d4a8b…`](https://stellar.expert/explorer/testnet/tx/6ea7e01d4a8ba3860fe757cfdf74856db4ae31ff0cc938856115065f856422bb) |  |
| draw_advance 200 USDC (over cap) | [`57e09ca00810…`](https://stellar.expert/explorer/testnet/tx/57e09ca00810a10af675e4095d6050d2a926398696d0718e5bbdfaff6c5a6cb0) | FAILED on-chain as expected |
| accrue_demo_yield 15 USDC | [`b71b7077219a…`](https://stellar.expert/explorer/testnet/tx/b71b7077219a17d58194c38f8cf3f8f18ab27cadbbad0b0df91cbc1996980f2e) |  |
| repay_advance (yield offset) | [`2b7b937cfef8…`](https://stellar.expert/explorer/testnet/tx/2b7b937cfef8322f46ec38cacc1a22fb55b26e37974f377820e360f69a1c1f4d) | paid 235.00 cash for a 250 advance |
| unlock_and_disburse | [`8e75a703d38a…`](https://stellar.expert/explorer/testnet/tx/8e75a703d38ae33e3e90d498e9aee8d04811412e67ad6222866342e16ace5db3) | beneficiary received 1000.00 USDC |
<!-- e2e:end -->

---

## Local setup

Requirements: Rust (stable) with the `wasm32v1-none` target, [`stellar` CLI](https://developers.stellar.org/docs/tools/cli) v30+, Node.js ≥ 22.12.

```bash
# 1. contracts: build and test
rustup target add wasm32v1-none
cd contracts/vaultline && cargo test && cd ../..

# 2. deploy a fresh stack to Testnet (funds via Friendbot, writes web/.env.local + deployment.json)
cd scripts && npm install && cd ..
node scripts/deploy-testnet.mjs

# 3. optional: replay the full lifecycle and record transaction hashes
node scripts/verify-e2e.mjs

# 4. run the app
cd web && npm install && npm run dev   # http://localhost:3000
```

`deploy-testnet.mjs` is safe to re-run: it reuses the relayer key in `scripts/.env` (gitignored, created on first run) and the USDC asset contract, then deploys new Vaultline and adapter instances.

> Behind an HTTP proxy, Node's built-in `fetch` needs `NODE_USE_ENV_PROXY=1`.

## Deploying to Vercel

1. Import the GitHub repository in Vercel.
2. Set **Root Directory** to `web`. The framework preset is detected as Next.js.
3. Add these environment variables (values from `web/.env.local` after running the deploy script; see [`web/.env.example`](web/.env.example)):

| Variable | Scope | Purpose |
|---|---|---|
| `NEXT_PUBLIC_STELLAR_NETWORK` | public | `testnet` |
| `NEXT_PUBLIC_RPC_URL` | public | `https://soroban-testnet.stellar.org` |
| `NEXT_PUBLIC_NETWORK_PASSPHRASE` | public | `Test SDF Network ; September 2015` |
| `NEXT_PUBLIC_VAULTLINE_CONTRACT_ID` | public | Vaultline contract |
| `NEXT_PUBLIC_YIELD_ADAPTER_ID` | public | Yield adapter contract |
| `NEXT_PUBLIC_USDC_TOKEN_ID` | public | Test USDC SAC |
| `NEXT_PUBLIC_USDC_ISSUER` | public | Test USDC issuer (G…) |
| `NEXT_PUBLIC_RELAYER_PUBLIC_KEY` | public | Relayer account, used as simulation source |
| `RELAYER_SECRET_KEY` | **server only** | Pays sponsored fees, mints faucet USDC, triggers demo yield |

4. Deploy. Passkeys are bound to the domain they were created on, so a passkey made on `localhost` will not work on the Vercel URL. Create a new one there.

## Repository layout

```
contracts/vaultline/   Soroban workspace: vaultline + yield_adapter (cargo test)
scripts/               deploy-testnet.mjs, verify-e2e.mjs, lib.mjs
web/                   Next.js app (Vercel root directory)
deployment.json        public contract IDs and Testnet transaction hashes
.github/workflows/     CI: cargo test + npm run build
```

## License

[MIT](LICENSE)
