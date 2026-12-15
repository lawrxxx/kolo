// Fee-sponsoring relayer compatible with smart-account-kit's RelayerClient:
// accepts { func, auth } (host function + signed auth entries) or { xdr }
// (a signed transaction to fee-bump). Users never need XLM.
import { NextResponse } from "next/server";
import { relayFeeBump, sponsorHostFunction } from "@/lib/relayer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { func?: string; auth?: string[]; xdr?: string };
    let out: { hash: string };
    if (typeof body.xdr === "string") {
      out = await relayFeeBump(body.xdr);
    } else if (typeof body.func === "string" && Array.isArray(body.auth)) {
      out = await sponsorHostFunction(body.func, body.auth);
    } else {
      return NextResponse.json({ success: false, error: "Expected { func, auth } or { xdr }" }, { status: 400 });
    }
    return NextResponse.json({ success: true, hash: out.hash, status: "SUCCESS" });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ success: false, error: message }, { status: 400 });
  }
}
