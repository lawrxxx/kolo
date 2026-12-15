"use client";

import * as React from "react";
import { ArrowUpRight, CircleCheck, CircleX, FileCode2, Ban, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger, SheetContent } from "@/components/ui/dialog";
import { CreateVaultDialog } from "@/components/create-vault-dialog";
import { useVaultline } from "@/components/vaultline-provider";
import { DEMO_YIELD, config, expertAccount, expertTx } from "@/lib/config";
import { short, usd } from "@/lib/format";
import { requestDemoYield } from "@/lib/stellar";
import { cn } from "@/lib/utils";

export function VaultList() {
  const { vaults, selectedId, select } = useVaultline();
  return (
    <div>
      <div className="flex items-center justify-between">
        <h3 className="text-[12px] uppercase tracking-[0.1em] text-ink/50">Your vaults</h3>
        <CreateVaultDialog />
      </div>
      <ul className="mt-3 space-y-0.5">
        {vaults.map((v) => (
          <li key={v.id.toString()}>
            <button
              onClick={() => select(v.id)}
              className={cn(
                "flex w-full items-baseline justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition",
                v.id === selectedId ? "bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)]" : "hover:bg-ink/[0.03]",
              )}
            >
              <span className="truncate text-[14px] text-ink">{v.name}</span>
              <span className={cn("figure shrink-0 text-[14px]", v.is_settled ? "text-ink/35" : "text-ink/70")}>
                {v.is_settled ? "Paid out" : usd(v.current_value, { cents: false })}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DemoControls() {
  const { selected, run, busy } = useVaultline();
  if (!selected || selected.is_settled) return null;
  return (
    <div className="rounded-xl bg-sand/70 p-5">
      <h3 className="text-[12px] uppercase tracking-[0.1em] text-ink/55">Judge demo controls</h3>
      <p className="mt-2 text-[13px] leading-relaxed text-ink/60">
        Testnet has no live Blend or DeFindex market for this USDC, so this adds real tokens to the strategy to stand in for
        90 days of yield. Every number stays on-chain.
      </p>
      <Button
        variant="outline"
        size="sm"
        className="mt-3.5 bg-white"
        disabled={busy !== null || selected.principal_deposited === 0n}
        onClick={() =>
          run(`Simulated +90 days of yield (${usd(DEMO_YIELD)})`, "vaultline.accrue_demo_yield", () =>
            requestDemoYield(selected.id),
          )
        }
        data-testid="simulate-yield"
      >
        <Sparkles /> {busy === "vaultline.accrue_demo_yield" ? "Accruing…" : `Simulate +90 Days Strategy Yield (+${usd(DEMO_YIELD)})`}
      </Button>
    </div>
  );
}

const StatusIcon = ({ s }: { s: "confirmed" | "failed" | "rejected" }) =>
  s === "confirmed" ? (
    <CircleCheck className="size-4 text-pine" />
  ) : s === "failed" ? (
    <CircleX className="size-4 text-rust" />
  ) : (
    <Ban className="size-4 text-rust" />
  );

export function ActivityLog() {
  const { activity } = useVaultline();
  return (
    <div>
      <h3 className="text-[12px] uppercase tracking-[0.1em] text-ink/50">On-chain activity</h3>
      {activity.length === 0 ? (
        <p className="mt-3 text-[13px] text-ink/45">Transactions from this account will appear here.</p>
      ) : (
        <ol className="mt-3 space-y-3.5" data-testid="activity">
          {activity.map((a) => (
            <li key={a.id} className="flex gap-2.5">
              <span className="mt-0.5">
                <StatusIcon s={a.status} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] leading-snug text-ink">{a.label}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-ink/45">
                  <span className="font-mono">{a.call}</span>
                  <span>{new Date(a.at).toLocaleTimeString()}</span>
                  {a.hash && (
                    <a
                      href={expertTx(a.hash)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-mono text-ink/60 underline decoration-ink/20 underline-offset-2 hover:text-ink"
                    >
                      {a.hash.slice(0, 8)}
                      <ArrowUpRight className="size-3" />
                    </a>
                  )}
                </div>
                {a.detail && <div className="mt-1 break-words font-mono text-[11.5px] text-rust">{a.detail}</div>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ProofRow({ label, value, href }: { label: string; value: string; href?: string }) {
  return (
    <div className="border-b border-ink/10 py-3">
      <div className="text-[12px] uppercase tracking-[0.08em] text-ink/45">{label}</div>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-flex items-center gap-1 break-all font-mono text-[12.5px] text-ink underline decoration-ink/20 underline-offset-2 hover:decoration-ink"
        >
          {value} <ArrowUpRight className="size-3 shrink-0" />
        </a>
      ) : (
        <div className="mt-1 break-all font-mono text-[12.5px] text-ink">{value}</div>
      )}
    </div>
  );
}

export function ProofDrawer() {
  const { session, selected, activity } = useVaultline();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button className="inline-flex items-center gap-1.5 text-[13px] text-ink/60 underline decoration-ink/20 underline-offset-4 hover:text-ink">
          <FileCode2 className="size-3.5" /> On-Chain Proof
        </button>
      </DialogTrigger>
      <SheetContent title="On-Chain Proof" description="Everything on this page is read from, and written to, Stellar Testnet.">
        <h4 className="font-serif text-[18px] text-ink">Contracts</h4>
        <ProofRow label="Vaultline contract" value={config.vaultlineId} href={expertAccount(config.vaultlineId)} />
        <ProofRow label="Yield strategy adapter" value={config.adapterId} href={expertAccount(config.adapterId)} />
        <ProofRow label="Test USDC (Stellar Asset Contract)" value={config.usdcId} href={expertAccount(config.usdcId)} />
        <ProofRow label="Network" value={`${config.passphrase} · ${config.rpcUrl}`} />
        {session && (
          <ProofRow
            label={session.kind === "passkey" ? "Your passkey smart account" : "Your demo account"}
            value={session.address}
            href={expertAccount(session.address)}
          />
        )}

        {selected && (
          <>
            <h4 className="mt-8 font-serif text-[18px] text-ink">Vault #{selected.id.toString()} state</h4>
            <p className="mt-1 text-[13px] text-ink/55">
              Result of simulating <code className="font-mono">get_vault({selected.id.toString()})</code>, in 7-decimal
              stroops.
            </p>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-ink px-4 py-3.5 font-mono text-[11.5px] leading-relaxed text-paper/90">
              {JSON.stringify(selected, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}
            </pre>
          </>
        )}

        <h4 className="mt-8 font-serif text-[18px] text-ink">Soroban invocations this session</h4>
        {activity.length === 0 ? (
          <p className="mt-2 text-[13px] text-ink/50">None yet.</p>
        ) : (
          activity.map((a) => (
            <ProofRow
              key={a.id}
              label={`${a.call} · ${a.status}`}
              value={a.hash ?? a.detail ?? "simulation only"}
              href={a.hash ? expertTx(a.hash) : undefined}
            />
          ))
        )}
        <p className="mt-6 text-[12px] text-ink/45">Relayer (pays fees for passkey accounts): {short(config.relayerPublicKey, 6)}</p>
      </SheetContent>
    </Dialog>
  );
}
