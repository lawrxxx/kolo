"use client";

import * as React from "react";
import { Check, Copy, ExternalLink, Fingerprint, KeyRound, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVaultline } from "@/components/vaultline-provider";
import { expertAccount } from "@/lib/config";
import { short, usd } from "@/lib/format";
import { requestFaucet } from "@/lib/stellar";

export function Header() {
  const { session, balance, signOut, run, busy } = useVaultline();
  const [copied, setCopied] = React.useState(false);

  const copy = async () => {
    if (!session) return;
    await navigator.clipboard.writeText(session.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <header className="border-b border-ink/10">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 sm:px-8">
        <a href="/" className="font-serif text-[22px] tracking-tight text-ink">
          Vaultline
        </a>
        <span className="hidden rounded-full bg-sand px-2.5 py-0.5 text-[11px] font-medium uppercase tracking-wider text-ink/60 sm:inline">
          Testnet
        </span>
        {session && (
          <div className="ml-auto flex flex-wrap items-center gap-2 sm:gap-3">
            <div className="text-right">
              <div className="text-[11px] uppercase tracking-wider text-ink/45">Wallet USDC</div>
              <div className="figure text-[17px] leading-tight" data-testid="wallet-balance">
                {usd(balance)}
              </div>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() =>
                run("Received 1,000 Test USDC", "usdc.mint", () => requestFaucet(session.address))
              }
            >
              {busy === "usdc.mint" ? "Minting…" : "Get 1,000 Test USDC"}
            </Button>
            <div className="flex items-center gap-1 rounded-full bg-white py-1 pl-3 pr-1 ring-1 ring-inset ring-ink/10">
              {session.kind === "passkey" ? (
                <Fingerprint className="size-3.5 text-pine" aria-label="Passkey account" />
              ) : (
                <KeyRound className="size-3.5 text-ink/50" aria-label="Demo account" />
              )}
              <span className="font-mono text-[12px] text-ink/80" title={session.address}>
                {short(session.address, 5)}
              </span>
              <button onClick={copy} className="rounded-full p-1.5 text-ink/45 hover:bg-ink/5 hover:text-ink" title="Copy address">
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </button>
              <a
                href={expertAccount(session.address)}
                target="_blank"
                rel="noreferrer"
                className="rounded-full p-1.5 text-ink/45 hover:bg-ink/5 hover:text-ink"
                title="View on Stellar Expert"
              >
                <ExternalLink className="size-3.5" />
              </a>
            </div>
            <Button variant="ghost" size="sm" onClick={signOut} title="Sign out or switch account">
              <LogOut /> <span className="hidden sm:inline">Switch account</span>
            </Button>
          </div>
        )}
      </div>
    </header>
  );
}
