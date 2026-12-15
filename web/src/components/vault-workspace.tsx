"use client";

import * as React from "react";
import { ArrowDownToLine, LifeBuoy, LockOpen, RotateCcw, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { useVaultline } from "@/components/vaultline-provider";
import { UNIT } from "@/lib/config";
import { countdown, short, toNumber, toUnits, usd } from "@/lib/format";
import { type ContractCallError, type VaultView, vaultline } from "@/lib/stellar";
import { cn } from "@/lib/utils";

function useNow() {
  const [now, setNow] = React.useState(() => Math.floor(Date.now() / 1000));
  React.useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function Stat({ label, value, sub, testId }: { label: string; value: React.ReactNode; sub?: React.ReactNode; testId?: string }) {
  return (
    <div className="py-5 sm:px-6 sm:first:pl-0">
      <div className="text-[12px] uppercase tracking-[0.1em] text-ink/50">{label}</div>
      <div className="figure mt-1.5 text-[30px] leading-none text-ink" data-testid={testId}>
        {value}
      </div>
      {sub && <div className="mt-2 text-[13px] text-ink/55">{sub}</div>}
    </div>
  );
}

function Section({
  icon: Icon,
  title,
  lead,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  lead: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-5 border-t border-ink/10 py-9 md:grid-cols-[minmax(0,15rem)_1fr] md:gap-10">
      <div>
        <h3 className="flex items-center gap-2 font-serif text-[21px] text-ink">
          <Icon className="size-[18px] text-ink/40" /> {title}
        </h3>
        <p className="mt-2 text-[14px] leading-relaxed text-ink/60">{lead}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function Row({ label, value, strong, minus }: { label: string; value: string; strong?: boolean; minus?: boolean }) {
  return (
    <div className={cn("flex items-baseline justify-between py-2.5", strong && "border-t border-ink/15 pt-3.5")}>
      <span className={cn("text-[14px]", strong ? "font-medium text-ink" : "text-ink/65")}>{label}</span>
      <span className={cn("figure", strong ? "text-[24px] text-ink" : "text-[18px] text-ink/80")}>
        {minus ? "− " : ""}
        {value}
      </span>
    </div>
  );
}

export function VaultWorkspace({ vault }: { vault: VaultView }) {
  const { session, run, busy, balance, log } = useVaultline();
  const now = useNow();
  const [depositAmt, setDepositAmt] = React.useState("1000");
  const [advance, setAdvance] = React.useState(0);
  const [guardrail, setGuardrail] = React.useState<ContractCallError | null>(null);
  const [probing, setProbing] = React.useState(false);

  const capUsd = Math.floor(toNumber(vault.available_advance_cap));
  React.useEffect(() => {
    setAdvance((a) => Math.min(a || Math.floor(capUsd * 0.8), capUsd));
  }, [capUsd]);
  React.useEffect(() => setGuardrail(null), [vault.id]);

  if (!session) return null;
  const s = session;

  const unlockAt = Number(vault.unlock_timestamp);
  const remaining = unlockAt - now;
  const unlocked = remaining <= 0;
  const progress = vault.target_amount > 0n ? Math.min(100, (toNumber(vault.current_value) / toNumber(vault.target_amount)) * 100) : 0;
  const yieldCredit = vault.accrued_yield < vault.advance_drawn ? vault.accrued_yield : vault.advance_drawn;
  const net = vault.net_repayment_due;
  const fortyFive = (vault.principal_deposited * 45n) / 100n;
  const settled = vault.is_settled;

  const deposit = async () => {
    let amt: bigint;
    try {
      amt = toUnits(depositAmt);
    } catch {
      return;
    }
    await run(`Deposited ${usd(amt)}`, "vaultline.deposit", () => vaultline.deposit(s, vault.id, amt));
  };

  const draw = () => {
    const amt = BigInt(advance) * UNIT;
    return run(`Drew ${usd(amt)} emergency self-advance`, "vaultline.draw_advance", () =>
      vaultline.drawAdvance(s, vault.id, amt),
    );
  };

  const testGuardrail = async () => {
    setProbing(true);
    const err = await vaultline.probeDraw(s, vault.id, fortyFive);
    setProbing(false);
    setGuardrail(err);
    log({
      label: `Over-limit draw of ${usd(fortyFive)} (45%)`,
      call: "vaultline.draw_advance",
      status: "rejected",
      detail: err ? err.message : "Unexpectedly accepted",
    });
  };

  const repay = () =>
    run(`Repaid advance: ${usd(yieldCredit)} from yield, ${usd(net)} cash`, "vaultline.repay_advance", () =>
      vaultline.repayAdvance(s, vault.id, net + 100n),
    );

  const unlock = () =>
    run(`Unlocked and sent ${usd(vault.current_value)} to ${short(vault.beneficiary)}`, "vaultline.unlock_and_disburse", () =>
      vaultline.unlock(s, vault.id),
    );

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[13px] text-ink/50">
            Vault #{vault.id.toString()} · Pays out to{" "}
            {vault.beneficiary === s.address ? "you" : <span className="font-mono">{short(vault.beneficiary, 5)}</span>}
          </p>
          <h2 className="mt-1 font-serif text-[34px] leading-tight tracking-tight text-ink sm:text-[40px]" data-testid="vault-name">
            {vault.name}
          </h2>
        </div>
        {settled && (
          <span className="rounded-full bg-pine-soft px-3 py-1 text-[13px] font-medium text-pine">Paid out</span>
        )}
      </div>

      <div className="mt-6 grid grid-cols-2 divide-ink/10 border-y border-ink/10 sm:grid-cols-4 sm:divide-x">
        <Stat label="Protected Vault Balance" value={usd(vault.current_value)} testId="vault-balance" sub={`${usd(vault.principal_deposited)} deposited`} />
        <Stat
          label="Target Goal Progress"
          value={`${progress.toFixed(0)}%`}
          sub={
            <span className="block">
              of {usd(vault.target_amount, { cents: false })}
              <span className="mt-2 block h-[3px] w-full rounded-full bg-ink/10">
                <span className="block h-full rounded-full bg-pine" style={{ width: `${progress}%` }} />
              </span>
            </span>
          }
        />
        <Stat label="Dollar Yield Shield" value={usd(vault.accrued_yield)} sub="earned, offsets any advance" testId="vault-yield" />
        <Stat
          label={settled ? "Unlocked" : "Unlocks in"}
          value={settled ? "Done" : countdown(remaining)}
          sub={new Date(unlockAt * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        />
      </div>

      {!settled && (
        <>
          <Section icon={ArrowDownToLine} title="Add to vault" lead="Moves USDC from your wallet into the vault's yield strategy.">
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink/40">$</span>
                <Input
                  aria-label="Deposit amount"
                  className="pl-7"
                  inputMode="decimal"
                  value={depositAmt}
                  onChange={(e) => setDepositAmt(e.target.value)}
                />
              </div>
              <Button onClick={deposit} disabled={busy !== null} data-testid="deposit">
                {busy === "vaultline.deposit" ? "Depositing…" : "Deposit"}
              </Button>
            </div>
            <p className="mt-2 text-[13px] text-ink/50">Wallet balance: {usd(balance)}</p>
          </Section>

          <Section
            icon={LifeBuoy}
            title="Emergency Self-Advance"
            lead="Borrow from your own vault, up to 30% of what you deposited. No lender, no credit check, no liquidation."
          >
            <div className="flex items-baseline justify-between">
              <span className="text-[14px] text-ink/65">Available 30% Emergency Line</span>
              <span className="figure text-[28px] text-pine" data-testid="advance-cap">
                {usd(vault.available_advance_cap)}
              </span>
            </div>
            {vault.advance_drawn > 0n && (
              <p className="mt-1 text-right text-[13px] text-ink/50">{usd(vault.advance_drawn)} already drawn</p>
            )}
            <div className="mt-6">
              <div className="mb-1 flex justify-between text-[13px] text-ink/55">
                <span>Advance amount</span>
                <span className="figure text-[16px] text-ink">{usd(BigInt(advance) * UNIT)}</span>
              </div>
              <Slider
                value={[advance]}
                min={0}
                max={Math.max(capUsd, 1)}
                step={1}
                disabled={capUsd < 1}
                onValueChange={([v]) => setAdvance(v)}
              />
            </div>
            <div className="mt-5 flex flex-wrap gap-2.5">
              <Button variant="accent" onClick={draw} disabled={busy !== null || advance < 1 || advance > capUsd} data-testid="draw">
                {busy === "vaultline.draw_advance" ? "Drawing…" : "Draw Emergency Self-Advance"}
              </Button>
              <Button
                variant="danger"
                onClick={testGuardrail}
                disabled={probing || vault.principal_deposited === 0n}
                data-testid="guardrail"
              >
                <ShieldAlert /> {probing ? "Asking the contract…" : "Test Over-Limit Guardrail (Attempt 45% Draw)"}
              </Button>
            </div>
            {guardrail && (
              <div className="mt-4 rounded-lg bg-rust-soft px-4 py-3 text-[14px] text-rust" data-testid="guardrail-result">
                <div className="font-medium">The vault contract refused a {usd(fortyFive)} draw.</div>
                <div className="mt-1 font-mono text-[12.5px]">{guardrail.message}</div>
                <div className="mt-1.5 text-[13px] text-rust/80">
                  Soroban simulation of <code>draw_advance</code> reverted, so no transaction could be signed.
                </div>
              </div>
            )}
          </Section>

          <Section
            icon={RotateCcw}
            title="Repay & restore"
            lead="Yield earned on your whole deposit is applied first. You only pay the difference in cash."
          >
            <Row label="Gross advance drawn" value={usd(vault.advance_drawn)} />
            <Row label="Accrued yield credit" value={usd(yieldCredit)} minus />
            <Row label="Net cash needed to restore full vault" value={usd(net)} strong />
            <Button
              className="mt-4"
              onClick={repay}
              disabled={busy !== null || vault.advance_drawn === 0n || balance < net}
              data-testid="repay"
            >
              {busy === "vaultline.repay_advance" ? "Repaying…" : "Repay & Restore Vault"}
            </Button>
            {vault.advance_drawn > 0n && balance < net && (
              <p className="mt-2 text-[13px] text-rust">Your wallet needs {usd(net)} to repay. Use the faucet above.</p>
            )}
          </Section>
        </>
      )}

      <Section
        icon={LockOpen}
        title="Maturity & payout"
        lead="On the unlock date the full balance goes to the beneficiary. Any unpaid advance is netted out."
      >
        {settled ? (
          <p className="text-[15px] text-ink/70">This vault has been paid out and closed.</p>
        ) : unlocked ? (
          <>
            <p className="text-[15px] text-ink/70">
              Ready. {usd(vault.current_value)} will go to{" "}
              {vault.beneficiary === s.address ? "your wallet" : <span className="font-mono">{short(vault.beneficiary, 6)}</span>}.
            </p>
            <Button className="mt-4" onClick={unlock} disabled={busy !== null} data-testid="unlock">
              {busy === "vaultline.unlock_and_disburse" ? "Paying out…" : "Unlock & Disburse"}
            </Button>
          </>
        ) : (
          <p className="text-[15px] text-ink/70">
            Locked for another <span className="figure text-ink">{countdown(remaining)}</span>. The contract rejects early
            withdrawal with <code className="font-mono text-[13px]">VaultStillLocked</code>.
          </p>
        )}
      </Section>
    </div>
  );
}
