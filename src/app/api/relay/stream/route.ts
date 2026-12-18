import {
  drainRelayEvents,
  relayErrorResponse,
  withRelay,
} from "@/lib/relay";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const STREAM_POLL_MS = 2_500;
const HEARTBEAT_MS = 12_000;

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token");
  if (!token) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let initialEvents: Record<string, unknown>[];
  let userId: string;
  try {
    const session = await withRelay((relay) => {
      const user = relay.getByToken(token);
      if (!user) return null;
      relay.touch(user.id);
      return { userId: user.id, hello: relay.hello(user) };
    });
    if (!session) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    userId = session.userId;
    initialEvents = [session.hello, ...(await drainRelayEvents(userId))];
  } catch (error) {
    return relayErrorResponse(error);
  }

  const encoder = new TextEncoder();
  let cleanupStream = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      let polling = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let lastTouch = Date.now();

      const write = (value: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(value));
        } catch {
          cleanup();
        }
      };

      const send = (event: Record<string, unknown>) => {
        write(`data: ${JSON.stringify(event)}\n\n`);
      };

      const cleanup = () => {
        if (!open) return;
        open = false;
        if (pollTimer) clearInterval(pollTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        req.signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {
          // The client may have closed the stream already.
        }
      };
      cleanupStream = cleanup;

      for (const event of initialEvents) send(event);

      pollTimer = setInterval(() => {
        if (!open || polling) return;
        polling = true;
        void (async () => {
          if (Date.now() - lastTouch >= HEARTBEAT_MS) {
            const active = await withRelay((relay) => relay.touch(userId));
            if (!active) {
              send({ type: "error", message: "Session expired. Start a new anonymous session." });
              cleanup();
              return;
            }
            lastTouch = Date.now();
          }
          const events = await drainRelayEvents(userId);
          for (const event of events) send(event);
        })()
          .catch((error: unknown) => {
            send({
              type: "error",
              message: "The shared relay is temporarily unavailable. Reconnecting…",
            });
            console.error("[relay-stream] Redis event poll failed.", error);
            cleanup();
          })
          .finally(() => {
            polling = false;
          });
      }, STREAM_POLL_MS);

      heartbeatTimer = setInterval(() => {
        write(`data: {"type":"ping","ts":${Date.now()}}\n\n`);
      }, HEARTBEAT_MS);

      req.signal.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      cleanupStream();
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
