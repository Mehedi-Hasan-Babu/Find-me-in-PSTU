import { relayErrorResponse, withRelay } from "@/lib/relay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    await withRelay(() => true);
    return Response.json({ ok: true, redis: "connected" });
  } catch (error) {
    return relayErrorResponse(error);
  }
}
