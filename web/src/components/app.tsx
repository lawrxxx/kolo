"use client";

import * as React from "react";
import { ArrowUpRight, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CreateVaultDialog } from "@/components/create-vault-dialog";
import { Header } from "@/components/header";
import { Onboarding } from "@/components/onboarding";
import { ActivityLog, DemoControls, ProofDrawer, VaultList } from "@/components/sidebar";
import { VaultWorkspace } from "@/components/vault-workspace";
import { VaultlineProvider, useVaultline } from "@/components/vaultline-provider";
import { expertTx, isConfigured } from "@/lib/config";

export function App() {
  return (
    <VaultlineProvider>
      <Shell />
    </VaultlineProvider>
  );
}

function Toast() {
  const { toast, setToast } = useVaultline();
  React.useEffect(() => {
    if (toast?.kind === "ok") {
      const t = setTimeout(() => setToast(null), 7000);
      return () => clearTimeout(t);
    }
  }, [toast, setToast]);
  if (!toast) return null;
  return (
    <div
      role="status"
      data-testid="toast"
      className={`fixed bottom-5 left-1/2 z-30 flex w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 items-start gap-3 rounded-xl px-4 py-3 text-[14px] shadow-lg ${
        toast.kind === "ok" ? "bg-ink text-paper" : "bg-rust text-white"
      }`}
    >
      <div className="min-w-0 flex-1 break-words">
        {toast.text}
        {toast.hash && (
          <a href={expertTx(toast.hash)} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-0.5 underline underline-offset-2 opacity-80 hover:opacity-100">
            View transaction <ArrowUpRight className="size-3" />
          </a>
        )}
      </div>
      <button onClick={() => setToast(null)} className="opacity-70 hover:opacity-100" aria-label="Dismiss">
        <X className="size-4" />
      </button>
    </div>
  );
}

function Shell() {
  const { ready, session, vaults, selected } = useVaultline();

  if (!isConfigured) {
    return (
      <main className="mx-auto max-w-xl px-6 py-24">
        <h1 className="font-serif text-3xl">Vaultline is not configured</h1>
        <p className="mt-3 text-ink/70">
          Run <code className="font-mono">node scripts/deploy-testnet.mjs</code> to deploy the contracts and write{" "}
          <code className="font-mono">web/.env.local</code>, or set the variables from <code className="font-mono">web/.env.example</code>.
        </p>
      </main>
    );
  }

  return (
    <>
      <Header />
      {!ready ? (
        <div className="flex justify-center py-32 text-ink/40">
          <Loader2 className="size-5 animate-spin" />
        </div>
      ) : !session ? (
        <Onboarding />
      ) : (
        <main className="mx-auto grid max-w-6xl gap-12 px-5 pb-28 pt-10 sm:px-8 lg:grid-cols-[1fr_19rem] lg:gap-14">
          <div className="min-w-0">
            {selected ? (
              <VaultWorkspace vault={selected} />
            ) : vaults.length === 0 ? (
              <EmptyState />
            ) : (
              <div className="py-20 text-center text-ink/40">
                <Loader2 className="mx-auto size-5 animate-spin" />
              </div>
            )}
          </div>
          <aside className="space-y-10 lg:border-l lg:border-ink/10 lg:pl-10">
            <VaultList />
            <DemoControls />
            <ActivityLog />
            <ProofDrawer />
          </aside>
        </main>
      )}
      <Toast />
    </>
  );
}

function EmptyState() {
  return (
    <div className="max-w-xl py-10">
      <p className="text-[13px] font-medium uppercase tracking-[0.14em] text-pine">Step one</p>
      <h2 className="mt-3 font-serif text-[36px] leading-tight tracking-tight">Name the bill you are saving for.</h2>
      <p className="mt-4 text-[16px] leading-relaxed text-ink/65">
        Each vault holds money for one obligation: next year's rent, a tuition payment, a quarterly tax bill. Choose how
        much and until when. You can add to it any time.
      </p>
      <div className="mt-8">
        <CreateVaultDialog trigger={<Button size="lg">Create your first vault</Button>} />
      </div>
    </div>
  );
}
