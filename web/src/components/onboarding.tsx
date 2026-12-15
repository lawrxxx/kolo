"use client";

import * as React from "react";
import { Fingerprint, KeyRound, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { useVaultline } from "@/components/vaultline-provider";
import {
  createDemoSession,
  createPasskeySession,
  decodeError,
  hasStoredDemoAccount,
  passkeySupported,
  requestFaucet,
  restorePasskeySession,
} from "@/lib/stellar";

export function Onboarding() {
  const { setSession, log } = useVaultline();
  const [step, setStep] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [name, setName] = React.useState("");
  const [canPasskey, setCanPasskey] = React.useState(false);
  const [storedDemo, setStoredDemo] = React.useState(false);

  React.useEffect(() => {
    setCanPasskey(passkeySupported());
    setStoredDemo(hasStoredDemoAccount());
  }, []);

  async function go(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(decodeError(e).message);
    } finally {
      setStep(null);
    }
  }

  const demo = (fresh: boolean) =>
    go(async () => {
      setStep("Creating your demo account…");
      const s = await createDemoSession(setStep, fresh);
      setStep("Sending 1,000 Test USDC…");
      const r = await requestFaucet(s.address).catch(() => null);
      setSession(s);
      if (r?.hash) log({ label: "Received 1,000 Test USDC", call: "usdc.mint", hash: r.hash, status: "confirmed" });
    });

  const passkey = () =>
    go(async () => {
      setStep("Waiting for your passkey…");
      const s = await createPasskeySession(name.trim());
      setStep("Sending 1,000 Test USDC…");
      const r = await requestFaucet(s.address).catch(() => null);
      setSession(s);
      if (r?.hash) log({ label: "Received 1,000 Test USDC", call: "usdc.mint", hash: r.hash, status: "confirmed" });
    });

  const signIn = () =>
    go(async () => {
      setStep("Waiting for your passkey…");
      const s = await restorePasskeySession(true);
      if (!s) throw new Error("No Vaultline passkey account was found on this device.");
      setSession(s);
    });

  return (
    <main className="mx-auto max-w-6xl px-5 pb-24 pt-14 sm:px-8 sm:pt-20">
      <div className="grid gap-14 lg:grid-cols-[1.2fr_1fr] lg:gap-20">
        <section>
          <p className="text-[13px] font-medium uppercase tracking-[0.14em] text-pine">Obligation vaults</p>
          <h1 className="mt-4 font-serif text-[42px] leading-[1.05] tracking-tight text-ink sm:text-[56px]">
            Set aside money for a big bill. Borrow from yourself if life happens first.
          </h1>
          <p className="mt-6 max-w-xl text-[17px] leading-relaxed text-ink/70">
            Lock dollars for rent, tuition or taxes until the day they are due. The money earns yield while it waits.
            If an emergency comes up, you can draw up to 30% of what you put in, with no credit check and no lender.
            The yield pays down that advance before you owe any cash.
          </p>
          <dl className="mt-12 grid max-w-xl grid-cols-3 gap-6 border-t border-ink/10 pt-6">
            {[
              ["30%", "of your own deposit available in an emergency"],
              ["$0", "network fees with a passkey account"],
              ["1 tap", "to restore the vault when you repay"],
            ].map(([k, v]) => (
              <div key={k}>
                <dt className="figure text-[28px] text-ink">{k}</dt>
                <dd className="mt-1 text-[13px] leading-snug text-ink/55">{v}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="lg:pt-4">
          <div className="rounded-2xl bg-white p-7 shadow-[0_1px_0_rgba(0,0,0,0.04),0_8px_30px_-12px_rgba(0,0,0,0.12)]">
            <h2 className="font-serif text-[24px] text-ink">Open your account</h2>
            <p className="mt-1.5 text-sm text-ink/60">Stellar Testnet. No real money moves.</p>

            <div className="mt-7">
              <Label htmlFor="name">Your name (shown on your passkey)</Label>
              <Input
                id="name"
                placeholder="Alex Rivera"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!canPasskey || step !== null}
              />
              <Button className="mt-3 w-full" size="lg" onClick={passkey} disabled={!canPasskey || step !== null}>
                <Fingerprint /> Create account with a passkey
              </Button>
              <button
                className="mt-2.5 w-full text-center text-[13px] text-ink/60 underline decoration-ink/20 underline-offset-4 hover:text-ink disabled:opacity-40"
                onClick={signIn}
                disabled={!canPasskey || step !== null}
              >
                I already have a passkey account
              </button>
              {!canPasskey && (
                <p className="mt-2 text-[13px] text-ink/50">This browser does not support passkeys. Use a demo account.</p>
              )}
            </div>

            <div className="my-7 flex items-center gap-3 text-[12px] uppercase tracking-wider text-ink/35">
              <span className="h-px flex-1 bg-ink/10" /> or <span className="h-px flex-1 bg-ink/10" />
            </div>

            <Button
              variant="outline"
              className="w-full"
              size="lg"
              onClick={() => demo(false)}
              disabled={step !== null}
              data-testid="demo-account"
            >
              <KeyRound /> {storedDemo ? "Resume demo account" : "Use a one-click demo account"}
            </Button>
            {storedDemo && (
              <button
                className="mt-2.5 w-full text-center text-[13px] text-ink/60 underline decoration-ink/20 underline-offset-4 hover:text-ink"
                onClick={() => demo(true)}
                disabled={step !== null}
              >
                Start a fresh demo account instead
              </button>
            )}
            <p className="mt-3 text-[13px] leading-relaxed text-ink/50">
              Creates a test key in this browser, funds it with Friendbot and sends 1,000 Test USDC. Good for automated or
              headless testing.
            </p>

            {step && (
              <p className="mt-5 flex items-center gap-2 text-sm text-pine">
                <Loader2 className="size-4 animate-spin" /> {step}
              </p>
            )}
            {error && <p className="mt-5 rounded-lg bg-rust-soft px-3.5 py-2.5 text-sm text-rust">{error}</p>}
          </div>
        </section>
      </div>
    </main>
  );
}
