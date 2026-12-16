import { NextResponse } from "next/server";
import { relay } from "@/lib/relay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Anonymous aggregate presence — available before authentication too. */
export async function GET() {
  const counts = relay.counts();
  return NextResponse.json(counts, {
    headers: { "Cache-Control": "no-store" },
  });
}
