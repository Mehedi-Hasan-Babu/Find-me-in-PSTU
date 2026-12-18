import { NextResponse } from "next/server";
import { relayErrorResponse, withRelay } from "@/lib/relay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Anonymous aggregate presence — available before authentication too. */
export async function GET() {
  try {
    const counts = await withRelay((relay) => relay.counts());
    return NextResponse.json(counts, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return relayErrorResponse(error);
  }
}
