import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { relay, hashRoll, touchStudent, type FilterMode } from "@/lib/relay";
import { FACULTY_BY_CODE, validateRoll } from "@/lib/pstu";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

/* Lightweight in-memory auth throttle — keeps the gate cheap under abuse. */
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
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "Malformed request." }, 400);
  }

  const type = typeof body.type === "string" ? body.type : "";

  /* ── AUTHENTICATE ─────────────────────────────────────────────────────── */
  if (type === "auth") {
    const ip = clientIp(req);
    if (throttled(ip)) {
      return json({ error: "Too many attempts. Wait a minute before trying again." }, 429);
    }

    const roll = typeof body.roll === "string" ? body.roll : "";
    const faculty = typeof body.faculty === "string" ? body.faculty : null;
    const programme = typeof body.programme === "string" ? body.programme : null;

    if (faculty && !FACULTY_BY_CODE[faculty]) {
      return json({ error: "Unknown faculty selection." }, 400);
    }

    const result = validateRoll(roll, { faculty, programme });
    if (!result.ok) return json({ error: result.error, field: result.field }, 422);

    const { parsed } = result;
    const rollHash = hashRoll(parsed.digits);
    touchStudent(rollHash, parsed.faculty, parsed.session, parsed.programme?.code);

    const { token, user } = relay.createSession({
      rollHash,
      faculty: parsed.faculty,
      session: parsed.session,
      programme: parsed.programme?.code,
    });

    return json({
      token,
      warning: result.warning ?? null,
      you: {
        alias: user.alias,
        anonId: user.anonId,
        faculty: parsed.faculty,
        facultyAbbr: parsed.facultyDef.abbr,
        facultyName: parsed.facultyDef.name,
        session: parsed.session,
        sessionLabel: parsed.sessionLabel,
        programme: parsed.programme?.code ?? null,
        programmeLabel: parsed.programme?.label ?? null,
      },
      counts: { online: 0, searching: 0, chatting: 0 },
    });
  }

  /* ── EVERYTHING ELSE REQUIRES A SESSION ───────────────────────────────── */
  const user = relay.getByToken(bearer(req, body));
  if (!user) {
    return json({ error: "Session expired. Please authenticate again." }, 401);
  }

  switch (type) {
    case "queue": {
      const f = body.filter;
      const filter: FilterMode = f === "faculty" || f === "session" ? f : "any";
      relay.enqueue(user.id, filter);
      return json({ ok: true });
    }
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
      const events = await relay.poll(user.id, timeout, body.sync === true);
      return json({ events });
    }
    case "filter":
      relay.setFilter(
        user.id,
        body.filter === "faculty" || body.filter === "session" ? body.filter : "any",
      );
      return json({ ok: true });
    case "share":
      relay.setShare(user.id, Boolean(body.share));
      return json({ ok: true });
    case "message":
      relay.message(user.id, typeof body.text === "string" ? body.text : "", body.cid as string);
      return json({ ok: true });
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
    case "report":
      relay.report(user.id, typeof body.reason === "string" ? body.reason : "No reason given");
      return json({ ok: true });
    case "leave":
      relay.endChat(user.id);
      return json({ ok: true });
    default:
      return json({ error: `Unknown action "${type}".` }, 400);
  }
}

export async function GET() {
  return json({ ok: true, service: "pstu-anon-relay", nonce: randomBytes(4).toString("hex") });
}
