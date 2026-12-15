// Judge demo control: the admin adds $18.50 of real Testnet USDC to one vault's
// strategy position, standing in for ~90 days of Blend/DeFindex yield.
import { NextResponse } from "next/server";
import { config, DEMO_YIELD } from "@/lib/config";
import { callOp, relayOperation, scU64, scI128 } from "@/lib/relayer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const { vaultId } = (await req.json()) as { vaultId?: string };
    if (!vaultId || !/^\d+$/.test(vaultId)) {
      return NextResponse.json({ success: false, error: "Invalid vault id" }, { status: 400 });
    }
    const { hash } = await relayOperation(
      callOp(config.vaultlineId, "accrue_demo_yield", scU64(BigInt(vaultId)), scI128(DEMO_YIELD)),
    );
    return NextResponse.json({ success: true, hash });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
