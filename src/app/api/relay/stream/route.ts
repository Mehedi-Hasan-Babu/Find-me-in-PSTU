import {
  authorizeRelayServiceRequest,
  forwardRelayRequest,
} from "@/lib/relayProxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Server-Sent Events uplink. One long-lived connection per anonymous guest
 * carries presence, matchmaking, typing cues, messages and read receipts.
 */
export async function GET(req: Request) {
  const upstream = await forwardRelayRequest(req, "/api/relay/stream");
  if (upstream) return upstream;

  const unauthorized = authorizeRelayServiceRequest(req);
  if (unauthorized) return unauthorized;

  const { relay } = await import("@/lib/relay");
  const url = new URL(req.url);
  const token = url.searchParams.get("token");
  const user = relay.getByToken(token);

  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  const encoder = new TextEncoder();
  const abort = new AbortController();
  let send: (evt: unknown) => void = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const write = (chunk: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          open = false;
        }
      };

      send = (evt: unknown) => write(`data: ${JSON.stringify(evt)}\n\n`);

      relay.attach(user.id, send);
      write(`retry: 1500\n\n`);
      send(relay.hello(user));

      // A real `data:` ping, not a comment: the client needs an event it can
      // actually observe to tell a live stream apart from one being buffered
      // by an intermediary.
      const heartbeat = setInterval(() => {
        write(`: hb ${Date.now()}\n\n`);
        write(`data: {"type":"ping","ts":${Date.now()}}\n\n`);
      }, 12_000);

      const cleanup = () => {
        if (!open) return;
        open = false;
        clearInterval(heartbeat);
        relay.detach(user.id, send);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      abort.signal.addEventListener("abort", cleanup);

      req.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
