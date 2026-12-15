import { UNIT } from "./config";

export function toUnits(input: string | number): bigint {
  const s = String(input).trim();
  if (!/^\d*(\.\d{0,7})?$/.test(s) || s === "" || s === ".") throw new Error("Enter a valid amount");
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole || "0") * UNIT + BigInt((frac + "0000000").slice(0, 7));
}

export function usd(units: bigint | number | undefined, opts: { cents?: boolean } = {}): string {
  const v = Number(units ?? 0n) / Number(UNIT);
  return v.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: opts.cents === false ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export const toNumber = (units: bigint) => Number(units) / Number(UNIT);

export function short(addr: string, n = 4) {
  return addr ? `${addr.slice(0, n)}…${addr.slice(-n)}` : "";
}

export function countdown(seconds: number): string {
  if (seconds <= 0) return "Unlocked";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}
