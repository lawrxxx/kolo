// Mints 1,000 Testnet USDC to a G- or C-address. The relayer is the asset issuer.
import { NextResponse } from "next/server";
import { config, FAUCET_AMOUNT } from "@/lib/config";
import { callOp, isValidAddress, relayOperation, scAddress, scI128 } from "@/lib/relayer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const { address } = (await req.json()) as { address?: string };
    if (!address || !isValidAddress(address)) {
      return NextResponse.json({ success: false, error: "Invalid Stellar address" }, { status: 400 });
    }
    const { hash } = await relayOperation(callOp(config.usdcId, "mint", scAddress(address), scI128(FAUCET_AMOUNT)));
    return NextResponse.json({ success: true, hash });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const hint = /trustline|TrustlineMissing|#13/i.test(message)
      ? "This account has no USDC trustline yet."
      : message;
    return NextResponse.json({ success: false, error: hint }, { status: 400 });
  }
}
