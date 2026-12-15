"use client";

import * as React from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { useVaultline } from "@/components/vaultline-provider";
import { toUnits } from "@/lib/format";
import { vaultline } from "@/lib/stellar";
import { cn } from "@/lib/utils";

const DURATIONS = [
  { label: "60 seconds", hint: "Judge quick-unlock", seconds: 60 },
  { label: "90 days", hint: "One quarter", seconds: 90 * 86400 },
  { label: "180 days", hint: "One semester", seconds: 180 * 86400 },
];

const SUGGESTIONS = ["Annual Apartment Rent", "Fall Tuition", "Q4 Tax Reserve"];

export function CreateVaultDialog({ trigger }: { trigger?: React.ReactNode }) {
  const { session, run, busy, select } = useVaultline();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [target, setTarget] = React.useState("1200");
  const [duration, setDuration] = React.useState(DURATIONS[0].seconds);
  const [selfBeneficiary, setSelfBeneficiary] = React.useState(true);
  const [beneficiary, setBeneficiary] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  if (!session) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    let targetUnits: bigint;
    try {
      targetUnits = toUnits(target);
      if (targetUnits <= 0n) throw new Error();
    } catch {
      return setError("Enter a target amount above zero.");
    }
    if (!name.trim()) return setError("Give this vault a name.");
    const to = selfBeneficiary ? session!.address : beneficiary.trim();
    if (!/^[GC][A-Z2-7]{55}$/.test(to)) return setError("Enter a valid Stellar address (G… or C…).");

    // Small buffer so the unlock time is still in the future when the ledger closes.
    const unlockAt = BigInt(Math.floor(Date.now() / 1000) + duration + 10);
    let created: bigint | null = null;
    const hash = await run(`Created “${name.trim()}”`, "vaultline.create_vault", async () => {
      const r = await vaultline.createVault(session!, {
        beneficiary: to,
        name: name.trim(),
        target: targetUnits,
        unlockAt,
      });
      created = r.returnValue != null ? BigInt(r.returnValue as bigint) : null;
      return r;
    });
    if (hash) {
      if (created != null) select(created);
      setOpen(false);
      setName("");
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button size="sm" variant="outline">
            <Plus /> New vault
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        title="Create an obligation vault"
        description="Lock money for one specific bill. It stays put until the date you choose."
      >
        <form onSubmit={submit} className="space-y-5">
          <div>
            <Label htmlFor="v-name">What is this money for?</Label>
            <Input id="v-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Annual Apartment Rent" maxLength={64} />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SUGGESTIONS.map((s) => (
                <button
                  type="button"
                  key={s}
                  onClick={() => setName(s)}
                  className="rounded-full bg-sand px-2.5 py-1 text-[12px] text-ink/70 hover:bg-ink/10"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div>
            <Label htmlFor="v-target">Target amount (USDC)</Label>
            <Input id="v-target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} />
          </div>

          <fieldset>
            <legend className="mb-1.5 text-[13px] font-medium text-ink/70">Lock until</legend>
            <div className="grid grid-cols-3 gap-2">
              {DURATIONS.map((d) => (
                <button
                  type="button"
                  key={d.seconds}
                  onClick={() => setDuration(d.seconds)}
                  aria-pressed={duration === d.seconds}
                  className={cn(
                    "rounded-lg px-3 py-2.5 text-left ring-1 ring-inset transition",
                    duration === d.seconds ? "bg-ink text-paper ring-ink" : "bg-white ring-ink/15 hover:ring-ink/30",
                  )}
                >
                  <div className="text-[14px] font-medium">{d.label}</div>
                  <div className={cn("text-[11px]", duration === d.seconds ? "text-paper/70" : "text-ink/50")}>{d.hint}</div>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-1.5 text-[13px] font-medium text-ink/70">Who receives the money at unlock?</legend>
            <div className="flex gap-4 text-[14px]">
              <label className="flex items-center gap-2">
                <input type="radio" checked={selfBeneficiary} onChange={() => setSelfBeneficiary(true)} className="accent-ink" />
                Me
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" checked={!selfBeneficiary} onChange={() => setSelfBeneficiary(false)} className="accent-ink" />
                Someone else (landlord, school)
              </label>
            </div>
            {!selfBeneficiary && (
              <>
                <Input
                  className="mt-2.5 font-mono text-[13px]"
                  placeholder="G… or C… address"
                  value={beneficiary}
                  onChange={(e) => setBeneficiary(e.target.value)}
                />
                <p className="mt-1.5 text-[12px] text-ink/50">
                  A G… account needs a USDC trustline to receive the payout. C… smart accounts do not.
                </p>
              </>
            )}
          </fieldset>

          {error && <p className="rounded-lg bg-rust-soft px-3.5 py-2.5 text-sm text-rust">{error}</p>}

          <Button type="submit" size="lg" className="w-full" disabled={busy !== null}>
            {busy === "vaultline.create_vault" ? "Creating on Stellar…" : "Create vault"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
