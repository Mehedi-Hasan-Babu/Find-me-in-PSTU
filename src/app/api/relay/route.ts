import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import {
  containsProfanity,
  MESSAGE_MODERATION_WARNING,
  NOTE_MODERATION_WARNING,
} from "@/lib/profanityFilter";
import {
  authorizeRelayServiceRequest,
  forwardRelayRequest,
} from "@/lib/relayProxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/* Limit guest-session creation without storing identity or chat data. */
const attempts = new Map<string, number[]>();
function throttled(ip: string): boolean {
  const now = Date.now();
  const list = (attempts.get(ip) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  attempts.set(ip, list);
  if (attempts.size > 5000) attempts.clear();
  return list.length > 30;
}

function clientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "local"
  );
}

function bearer(req: Request, body: Record<string, unknown>): string | null {
  const h = req.headers.get("authorization");
  if (h?.toLowerCase().startsWith("bearer ")) return h.slice(7).trim();
  return typeof body.token === "string" ? body.token : null;
}

export async function POST(req: Request) {
  const upstream = await forwardRelayRequest(req, "/api/relay");
  if (upstream) return upstream;

  const unauthorized = authorizeRelayServiceRequest(req);
  if (unauthorized) return unauthorized;

  const { relay } = await import("@/lib/relay");

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Malformed request." }, 400);
  }

  const type = typeof body.type === "string" ? body.type : "";

  /* ── START AN ANONYMOUS SESSION ───────────────────────────────────────── */
  if (type === "guest") {
    const ip = clientIp(req);
    if (throttled(ip)) {
      return json({ error: "Too many sessions. Wait a minute before trying again." }, 429);
    }

    const { token, user } = relay.createSession();

    return json({
      token,
      you: {
        alias: user.alias,
        anonId: user.anonId,
      },
      counts: { online: 0, searching: 0, chatting: 0 },
    });
  }

  /* ── EVERYTHING ELSE REQUIRES A SESSION ───────────────────────────────── */
  const user = relay.getByToken(bearer(req, body));
  if (!user) {
    return json({ error: "Session expired. Start a new anonymous session." }, 401);
  }

  const requiresPledge =
    type === "queue" ||
    type === "demo" ||
    type === "invite" ||
    type === "next" ||
    (type === "respond_invite" && body.accept === true);
  if (requiresPledge && !relay.hasPledged(user.id)) {
    return json({ error: "Please accept the respect pledge before starting a conversation." }, 403);
  }

  switch (type) {
    case "pledge":
      return relay.pledge(user.id)
        ? json({ ok: true })
        : json({ error: "Could not record your pledge for this session." }, 409);
    case "queue":
      relay.enqueue(user.id);
      return json({ ok: true });
    case "note": {
      if (typeof body.note !== "string") {
        return json({ error: "A note must be text." }, 400);
      }
      if (containsProfanity(body.note.slice(0, 160))) {
        return json({ error: NOTE_MODERATION_WARNING }, 400);
      }
      const note = relay.setNote(user.id, body.note);
      return note === null
        ? json({ error: "Could not update your note. Please try again." }, 409)
        : json({ ok: true, note });
    }
    case "invite": {
      if (typeof body.targetId !== "string") {
        return json({ error: "Choose an online user to invite." }, 400);
      }
      const error = relay.sendInvite(user.id, body.targetId);
      return error ? json({ error }, 409) : json({ ok: true });
    }
    case "respond_invite": {
      if (typeof body.inviteId !== "string" || typeof body.accept !== "boolean") {
        return json({ error: "Invalid invite response." }, 400);
      }
      const error = relay.respondInvite(user.id, body.inviteId, body.accept);
      return error ? json({ error }, 409) : json({ ok: true });
    }
    case "cancel_invite":
      if (typeof body.inviteId !== "string") {
        return json({ error: "Invalid invite." }, 400);
      }
      relay.cancelInvite(user.id, body.inviteId);
      return json({ ok: true });
    case "cancel_queue":
      relay.cancelQueue(user.id);
      return json({ ok: true });
    case "demo":
      relay.demoMatch(user.id);
      return json({ ok: true });
    case "poll": {
      const requested = Number(body.timeout);
      const timeout = Number.isFinite(requested)
        ? Math.min(Math.max(requested, 1_000), 30_000)
        : 20_000;
      const onAbort = () => relay.detachPoll(user.id);
      req.signal.addEventListener("abort", onAbort, { once: true });
      try {
        const events = await relay.poll(user.id, timeout, body.sync === true);
        return json({ events });
      } finally {
        req.signal.removeEventListener("abort", onAbort);
      }
    }
    case "message": {
      if (typeof body.text !== "string") {
        return json({ error: "A message must be text." }, 400);
      }
      if (containsProfanity(body.text.slice(0, 500))) {
        return json({ error: MESSAGE_MODERATION_WARNING }, 400);
      }
      relay.message(user.id, body.text, body.cid as string);
      return json({ ok: true });
    }
    case "typing":
      relay.typing(user.id);
      return json({ ok: true });
    case "read":
      relay.markRead(user.id);
      return json({ ok: true });
    case "next":
      relay.skip(user.id);
      return json({ ok: true });
    case "end":
      relay.endChat(user.id);
      return json({ ok: true });
    case "block":
      relay.block(user.id);
      return json({ ok: true });
    case "leave":
      relay.leave(user.id);
      return json({ ok: true });
    default:
      return json({ error: `Unknown action "${type}".` }, 400);
  }
}

export async function GET(req: Request) {
  const upstream = await forwardRelayRequest(req, "/api/relay");
  if (upstream) return upstream;

  const unauthorized = authorizeRelayServiceRequest(req);
  if (unauthorized) return unauthorized;

  return json({ ok: true, service: "pstu-anon-relay", nonce: randomBytes(4).toString("hex") });
}
