"use client";

import * as React from "react";
import { isConfigured } from "@/lib/config";
import {
  type Session,
  type VaultView,
  ContractCallError,
  signOutDemo,
  decodeError,
  loadDemoSession,
  restorePasskeySession,
  signOutPasskey,
  usdcBalance,
  vaultline,
} from "@/lib/stellar";

export type Activity = {
  id: string;
  at: number;
  label: string;
  call: string;
  hash?: string;
  status: "confirmed" | "failed" | "rejected";
  detail?: string;
};

type Ctx = {
  ready: boolean;
  session: Session | null;
  setSession: (s: Session | null) => void;
  signOut: () => Promise<void>;
  balance: bigint;
  vaults: VaultView[];
  selectedId: bigint | null;
  select: (id: bigint) => void;
  selected: VaultView | null;
  refresh: () => Promise<void>;
  activity: Activity[];
  log: (a: Omit<Activity, "id" | "at">) => void;
  /** Runs a transaction, logs it and refreshes state. Returns the hash or null on failure. */
  run: (label: string, call: string, fn: () => Promise<{ hash: string }>) => Promise<string | null>;
  busy: string | null;
  toast: { kind: "ok" | "error"; text: string; hash?: string } | null;
  setToast: (t: Ctx["toast"]) => void;
};

const VaultlineContext = React.createContext<Ctx | null>(null);

export function useVaultline() {
  const c = React.useContext(VaultlineContext);
  if (!c) throw new Error("useVaultline outside provider");
  return c;
}

const activityKey = (addr: string) => `vaultline.activity.${addr}`;

export function VaultlineProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = React.useState(false);
  const [session, setSessionState] = React.useState<Session | null>(null);
  const [balance, setBalance] = React.useState(0n);
  const [vaults, setVaults] = React.useState<VaultView[]>([]);
  const [selectedId, setSelectedId] = React.useState<bigint | null>(null);
  const [activity, setActivity] = React.useState<Activity[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [toast, setToast] = React.useState<Ctx["toast"]>(null);

  // Restore a session on load: demo key first, then a stored passkey session.
  React.useEffect(() => {
    (async () => {
      try {
        const demo = loadDemoSession();
        if (demo) setSessionState(demo);
        else if (isConfigured) {
          const pk = await restorePasskeySession().catch(() => null);
          if (pk) setSessionState(pk);
        }
      } finally {
        setReady(true);
      }
    })();
  }, []);

  React.useEffect(() => {
    if (!session) return setActivity([]);
    try {
      setActivity(JSON.parse(localStorage.getItem(activityKey(session.address)) ?? "[]"));
    } catch {
      setActivity([]);
    }
  }, [session]);

  const log = React.useCallback(
    (a: Omit<Activity, "id" | "at">) => {
      if (!session) return;
      setActivity((prev) => {
        const next = [{ ...a, id: crypto.randomUUID(), at: Date.now() }, ...prev].slice(0, 60);
        localStorage.setItem(activityKey(session.address), JSON.stringify(next));
        return next;
      });
    },
    [session],
  );

  const refresh = React.useCallback(async () => {
    if (!session || !isConfigured) return;
    const [bal, ids] = await Promise.all([
      usdcBalance(session.address),
      vaultline.getUserVaults(session.address).catch(() => [] as bigint[]),
    ]);
    setBalance(bal);
    const views = await Promise.all(ids.map((id) => vaultline.getVault(BigInt(id))));
    views.sort((a, b) => Number(b.id - a.id));
    setVaults(views);
    setSelectedId((cur) => (cur != null && views.some((v) => v.id === cur) ? cur : (views[0]?.id ?? null)));
  }, [session]);

  React.useEffect(() => {
    refresh().catch(() => {});
    if (!session) return;
    const t = setInterval(() => refresh().catch(() => {}), 15_000);
    return () => clearInterval(t);
  }, [session, refresh]);

  const run = React.useCallback<Ctx["run"]>(
    async (label, call, fn) => {
      setBusy(call);
      setToast(null);
      try {
        const { hash } = await fn();
        log({ label, call, hash, status: "confirmed" });
        setToast({ kind: "ok", text: `${label} confirmed on Stellar Testnet`, hash });
        await refresh().catch(() => {});
        return hash;
      } catch (e) {
        const err = e instanceof ContractCallError ? e : decodeError(e);
        log({ label, call, hash: err.hash, status: err.hash ? "failed" : "rejected", detail: err.message });
        setToast({ kind: "error", text: err.message, hash: err.hash });
        return null;
      } finally {
        setBusy(null);
      }
    },
    [log, refresh],
  );

  const setSession = React.useCallback((s: Session | null) => {
    setVaults([]);
    setSelectedId(null);
    setBalance(0n);
    setSessionState(s);
  }, []);

  const signOut = React.useCallback(async () => {
    if (session?.kind === "demo") signOutDemo();
    if (session?.kind === "passkey") await signOutPasskey().catch(() => {});
    setSession(null);
  }, [session, setSession]);

  const selected = vaults.find((v) => v.id === selectedId) ?? null;

  const value: Ctx = {
    ready,
    session,
    setSession,
    signOut,
    balance,
    vaults,
    selectedId,
    select: setSelectedId,
    selected,
    refresh,
    activity,
    log,
    run,
    busy,
    toast,
    setToast,
  };
  return <VaultlineContext.Provider value={value}>{children}</VaultlineContext.Provider>;
}
