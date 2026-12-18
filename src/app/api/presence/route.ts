import { NextResponse } from "next/server";
import {
  authorizeRelayServiceRequest,
  forwardRelayRequest,
} from "@/lib/relayProxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Anonymous aggregate presence — available before authentication too. */
export async function GET(req: Request) {
  const upstream = await forwardRelayRequest(req, "/api/presence");
  if (upstream) return upstream;

  const unauthorized = authorizeRelayServiceRequest(req);
  if (unauthorized) return unauthorized;

  const { relay } = await import("@/lib/relay");
  const counts = relay.counts();
  return NextResponse.json(counts, {
    headers: { "Cache-Control": "no-store" },
  });
}
