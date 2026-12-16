/**
 * ─────────────────────────────────────────────────────────────────────────────
 * RELAY ENGINE — presence, FIFO matchmaking queue, ephemeral 1-on-1 rooms
 * ─────────────────────────────────────────────────────────────────────────────
 * In-process, memory-resident, zero persistence by design: rooms are dropped
 * the moment a chat ends, so no transcript ever reaches disk.
 *
 * A single instance is hung off globalThis so every route handler in the
 * Next.js server process shares one queue and one presence set.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "@/db";
import { reports, verifiedStudents } from "@/db/schema";
import { eq } from "drizzle-orm";

export type FilterMode = "any" | "faculty" | "session";
export type UserState = "lobby" | "queue" | "chat";

export interface Counts {
  online: number;
  searching: number;
  chatting: number;
}

export interface RelayEvent {
  type?: string;
  [k: string]: unknown;
}

interface ChatEntry {
  id: string;
  kind: "msg" | "sys";
  from?: string;
  text: string;
  ts: number;
  cid?: string;
}

interface User {
  id: string;
  token: string;
  rollHash: string;
  faculty: string;
  session: string;
  programme?: string;
  alias: string;
  anonId: string;
  state: UserState;
  filter: FilterMode;
  share: boolean;
  roomId: string | null;
  partnerId: string | null;
  lastPartner: string | null;
  lastPartnerAt: number;
  blocked: Set<string>;
  queueSince: number;
  lastTypingAt: number;
  typingTimer: ReturnType<typeof setTimeout> | null;
  offlineTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
  /** Simulated peer used by "test it alone" — never counted as a real student. */
  isBot?: boolean;
}

/** Scripted lines for the solo test partner. */
const BOT_LINES = [
  "hi — I'm the test partner. Everything you send arrives here instantly.",
  "nice. typing indicator, timestamps and read ticks are all live right now.",
  "try a link, or a message right up against the 500 character limit.",
  "Esc skips to the next partner, End drops you back in the lobby.",
  "none of this is stored, so the transcript vanishes when you leave.",
  "ok — open a second window with a different roll number to try a real match.",
];

interface Room {
  id: string;
  a: string;
  b: string;
  messages: ChatEntry[];
  startedAt: number;
}

type Send = (evt: RelayEvent) => void;

/* ── alias generation ─────────────────────────────────────────────────────── */

const HANDLES = [
  "Mangrove", "Hilsa", "Delta", "Monsoon", "Cyclone", "Bamboo", "Ferry",
  "Tide", "Radar", "Lighthouse", "Estuary", "Payra", "Rangabali", "Kuakata",
  "Dumki", "Meghna", "Padma", "Bhatiali", "Alpona", "Terracotta",
  "Kirtankhola", "Shrimp", "Heron", "Osprey", "Barguna", "Kawlata",
];

function makeAlias(): { alias: string; anonId: string } {
  const anonId = String(Math.floor(1000 + Math.random() * 9000));
  const handle = HANDLES[Math.floor(Math.random() * HANDLES.length)];
  return { alias: `${handle} #${anonId}`, anonId };
}

export function hashRoll(roll: string): string {
  const pepper = process.env.AUTH_PEPPER || "pstu-anon-relay::v1";
  return createHash("sha256").update(`${pepper}::${roll}`).digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/* ── engine ───────────────────────────────────────────────────────────────── */

class Relay {
  private users = new Map<string, User>();
  private byToken = new Map<string, User>();
  private rooms = new Map<string, Room>();
  private queue: string[] = [];
  private listeners = new Map<string, Set<Send>>();

  /* ── accounts ──────────────────────────────────────────────────────────── */

  createSession(input: {
    rollHash: string;
    faculty: string;
    session: string;
    programme?: string;
  }): { token: string; user: User } {
    // Re-use the session if the same verified roll re-authenticates, so a
    // refresh does not orphan a partner mid-chat.
    for (const u of this.users.values()) {
      if (safeEqual(u.rollHash, input.rollHash)) {
        this.release(u, "disconnected");
        u.faculty = input.faculty;
        u.session = input.session;
        u.programme = input.programme;
        u.state = "lobby";
        u.filter = "any";
        u.share = false;
        u.createdAt = Date.now();
        return { token: u.token, user: u };
      }
    }

    const { alias, anonId } = makeAlias();
    const user: User = {
      id: randomBytes(9).toString("hex"),
      token: randomBytes(24).toString("hex"),
      rollHash: input.rollHash,
      faculty: input.faculty,
      session: input.session,
      programme: input.programme,
      alias,
      anonId,
      state: "lobby",
      filter: "any",
      share: false,
      roomId: null,
      partnerId: null,
      lastPartner: null,
      lastPartnerAt: 0,
      blocked: new Set(),
      queueSince: 0,
      lastTypingAt: 0,
      typingTimer: null,
      offlineTimer: null,
      createdAt: Date.now(),
    };
    this.users.set(user.id, user);
    this.byToken.set(user.token, user);
    return { token: user.token, user };
  }

  getByToken(token: string | null | undefined): User | null {
    if (!token) return null;
    return this.byToken.get(token) ?? null;
  }

  /* ── presence transport ────────────────────────────────────────────────── */

  attach(userId: string, send: Send): void {
    // The stream now delivers live — don't replay held events on top of `hello`.
    this.releaseTransport(userId);

    const set = this.listeners.get(userId) ?? new Set<Send>();
    set.add(send);
    this.listeners.set(userId, set);

    const u = this.users.get(userId);
    if (u?.offlineTimer) {
      clearTimeout(u.offlineTimer);
      u.offlineTimer = null;
    }
    this.broadcastPresence();
  }

  detach(userId: string, send: Send): void {
    const set = this.listeners.get(userId);
    set?.delete(send);
    if (set && set.size === 0) this.listeners.delete(userId);

    const u = this.users.get(userId);
    if (!u) return;
    // Grace window so an EventSource auto-reconnect does not drop a live chat.
    if (this.listeners.has(userId)) return;
    if (u.offlineTimer) clearTimeout(u.offlineTimer);
    u.offlineTimer = setTimeout(() => this.offline(userId), 8000);
  }

  /** Pollers that are currently parked inside a long-poll request. */
  private waiters = new Map<
    string,
    { resolve: (events: RelayEvent[]) => void; timer: ReturnType<typeof setTimeout> }
  >();
  /** Events that arrived while nobody was attached — drained by the next poll. */
  private backlog = new Map<string, RelayEvent[]>();

  private emitTo(userId: string, evt: RelayEvent): void {
    const waiter = this.waiters.get(userId);
    if (waiter) {
      this.waiters.delete(userId);
      clearTimeout(waiter.timer);
      const pending = this.backlog.get(userId) ?? [];
      this.backlog.delete(userId);
      waiter.resolve(pending.length ? [...pending, evt] : [evt]);
      return;
    }

    const set = this.listeners.get(userId);
    if (set) {
      for (const send of set) {
        try {
          send(evt);
        } catch {
          /* dead socket, cleaned up by its own abort handler */
        }
      }
      return;
    }

    // Nobody attached right now (between polls, or during an SSE blip) — hold
    // the event briefly instead of dropping it.
    const held = this.backlog.get(userId) ?? [];
    held.push(evt);
    while (held.length > 100) held.shift();
    this.backlog.set(userId, held);
  }

  /**
   * Long-poll fallback for environments where the SSE stream is blocked or
   * buffered by a proxy. Returns as soon as an event is available.
   */
  poll(userId: string, timeoutMs = 20_000, sync = false): Promise<RelayEvent[]> {
    // Pollers hold no socket, so refresh their liveness stamp here — otherwise
    // the offline sweeper would evict an actively polling student.
    const self = this.users.get(userId);
    if (self) {
      self.createdAt = Date.now();
      // Cancel the grace timer armed when the (now dead) SSE dropped.
      if (self.offlineTimer) {
        clearTimeout(self.offlineTimer);
        self.offlineTimer = null;
      }
    }
    // The client chose this transport, so a stale SSE listener from the same
    // session must stop swallowing events into a socket nobody is reading.
    if (this.listeners.has(userId)) {
      this.listeners.delete(userId);
      this.broadcastPresence();
    }

    const queued = this.backlog.get(userId);
    if (sync && self) {
      // First poll after a transport switch: replay the whole room state so a
      // stalled stream cannot leave the client believing it is still in the
      // lobby (or missing a partner/messages that arrived while it was blind).
      this.backlog.delete(userId);
      return Promise.resolve([this.hello(self), ...(queued ?? [])]);
    }
    if (queued && queued.length) {
      this.backlog.delete(userId);
      return Promise.resolve(queued);
    }
    const existing = this.waiters.get(userId);
    if (existing) {
      clearTimeout(existing.timer);
      this.waiters.delete(userId);
      existing.resolve([]);
    }
    return new Promise<RelayEvent[]>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(userId);
        resolve([]);
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.waiters.set(userId, { resolve, timer });
    });
  }

  private releaseTransport(userId: string): void {
    const waiter = this.waiters.get(userId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.waiters.delete(userId);
      waiter.resolve([]);
    }
    this.backlog.delete(userId);
  }

  counts(): Counts {
    return {
      // bots hold no socket, so open connections are always real students
      online: this.listeners.size,
      searching: this.queue.length,
      chatting: this.rooms.size,
    };
  }

  private broadcastPresence(): void {
    const evt: RelayEvent = { type: "presence", ...this.counts() };
    const ids = new Set<string>([
      ...this.listeners.keys(),
      ...this.waiters.keys(),
      ...this.backlog.keys(),
    ]);
    for (const id of ids) this.emitTo(id, evt);
  }

  hello(user: User): RelayEvent {
    const evt: RelayEvent = {
      type: "hello",
      you: {
        alias: user.alias,
        anonId: user.anonId,
        faculty: user.faculty,
        session: user.session,
        programme: user.programme,
        state: user.state,
        filter: user.filter,
        share: user.share,
      },
      counts: this.counts(),
      queueSince: user.queueSince || null,
    };
    if (user.state === "chat" && user.roomId) {
      const room = this.rooms.get(user.roomId);
      const partner = user.partnerId ? this.users.get(user.partnerId) : null;
      if (room && partner) {
        evt.partner = this.partnerView(user, partner);
        evt.messages = room.messages.map((m) => this.entryView(user, m));
        evt.roomId = room.id;
      }
    }
    return evt;
  }

  private partnerView(me: User, p: User): Record<string, unknown> {
    const shared = me.share && p.share;
    return {
      alias: p.alias,
      anonId: p.anonId,
      ...(shared ? { faculty: p.faculty, session: p.session, programme: p.programme } : {}),
      shared,
    };
  }

  private entryView(me: User, m: ChatEntry): Record<string, unknown> {
    return {
      id: m.id,
      kind: m.kind,
      text: m.text,
      ts: m.ts,
      from: m.from ?? null,
      mine: m.from === me.id,
    };
  }

  /* ── matchmaking ───────────────────────────────────────────────────────── */

  enqueue(userId: string, filter: FilterMode): void {
    const u = this.users.get(userId);
    if (!u || u.state === "chat") return;
    u.filter = filter;
    if (u.state !== "queue") {
      u.state = "queue";
      u.queueSince = Date.now();
      if (!this.queue.includes(userId)) this.queue.push(userId);
      this.emitTo(userId, { type: "queue_joined", since: u.queueSince, filter });
      // Nobody else in the line? Fall back to the scripted partner so the
      // primary button can never dead-end into an infinite spinner.
      this.armFallback(u);
    }
    this.drain();
  }

  private demoFallbacks = new Map<string, ReturnType<typeof setTimeout>>();

  private clearFallback(u: User): void {
    const t = this.demoFallbacks.get(u.id);
    if (t) {
      clearTimeout(t);
      this.demoFallbacks.delete(u.id);
    }
  }

  private armFallback(u: User): void {
    this.clearFallback(u);
    const ms = Number(process.env.DEMO_FALLBACK_MS ?? 4000);
    const handle = setTimeout(() => {
      this.demoFallbacks.delete(u.id);
      // Re-check: a real student may have arrived, or the student may have left.
      if (u.state !== "queue" || u.partnerId) return;
      if (this.queue.length >= 2) return; // drain() will pair them properly
      this.demoMatch(u.id);
    }, Number.isFinite(ms) && ms > 0 ? ms : 4000);
    if (typeof handle.unref === "function") handle.unref();
    this.demoFallbacks.set(u.id, handle);
  }

  cancelQueue(userId: string): void {
    const u = this.users.get(userId);
    if (!u || u.state !== "queue") return;
    this.queue = this.queue.filter((id) => id !== userId);
    this.clearFallback(u);
    u.state = "lobby";
    u.queueSince = 0;
    this.emitTo(userId, { type: "queue_cancelled" });
    this.broadcastPresence();
  }

  setFilter(userId: string, filter: FilterMode): void {
    const u = this.users.get(userId);
    if (!u) return;
    u.filter = filter;
    this.emitTo(userId, { type: "filter_set", filter });
    if (u.state === "queue") {
      // A tighter filter may invalidate the current position — re-run the queue.
      this.drain();
    }
  }

  setShare(userId: string, share: boolean): void {
    const u = this.users.get(userId);
    if (!u) return;
    u.share = share;
    this.emitTo(userId, { type: "share_set", share });
  }

  private compatible(a: User, b: User): boolean {
    if (a.blocked.has(b.rollHash) || b.blocked.has(a.rollHash)) return false;
    if (a.filter === "session" || b.filter === "session") return a.session === b.session;
    if (a.filter === "faculty" || b.filter === "faculty") return a.faculty === b.faculty;
    return true;
  }

  /** FIFO pairing: earliest possible compatible pair, repeat-pair avoidance. */
  private drain(): void {
    for (let guard = 0; guard < 64; guard++) {
      this.queue = this.queue.filter((id) => this.users.get(id)?.state === "queue");
      if (this.queue.length < 2) break;

      let pi = -1;
      let pj = -1;
      let fi = -1;
      let fj = -1;
      const now = Date.now();

      for (let i = 0; i < this.queue.length; i++) {
        for (let j = i + 1; j < this.queue.length; j++) {
          const a = this.users.get(this.queue[i]);
          const b = this.users.get(this.queue[j]);
          if (!a || !b || !this.compatible(a, b)) continue;
          const recentlyPaired =
            (a.lastPartner === b.id && now - a.lastPartnerAt < 45000) ||
            (b.lastPartner === a.id && now - b.lastPartnerAt < 45000);
          if (!recentlyPaired) {
            pi = i;
            pj = j;
            break;
          }
          if (fi < 0) {
            fi = i;
            fj = j;
          }
        }
        if (pi >= 0) break;
      }

      if (pi < 0) {
        if (fi < 0) break; // nobody in the queue can pair right now
        const ca = this.users.get(this.queue[fi]);
        const cb = this.users.get(this.queue[fj]);
        // Repeat-pair penalty: only fall back to someone you just spoke to once
        // the line has genuinely been waiting for a fresh partner.
        if (!ca || !cb || now - Math.max(ca.queueSince, cb.queueSince) < 6000) break;
        pi = fi;
        pj = fj;
      }

      const aId = this.queue[pj];
      const bId = this.queue[pi];
      // splice highest index first so the lower index stays valid
      this.queue.splice(Math.max(pi, pj), 1);
      this.queue.splice(Math.min(pi, pj), 1);

      const a = this.users.get(aId);
      const b = this.users.get(bId);
      if (a && b) this.pair(a, b);
    }
    // Nobody was eligible this pass — re-arm so a 6s repeat-pair penalty or a
    // late-arriving filter match never leaves the queue stalled.
    if (this.queue.length >= 2) this.scheduleDrain(6500);
    this.broadcastPresence();
  }

  private drainTimer: ReturnType<typeof setTimeout> | null = null;

  private scheduleDrain(delay: number): void {
    if (this.drainTimer) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drain();
    }, delay);
    if (typeof this.drainTimer.unref === "function") this.drainTimer.unref();
  }

  private pair(a: User, b: User): void {
    const roomId = randomBytes(6).toString("hex");
    const room: Room = { id: roomId, a: a.id, b: b.id, messages: [], startedAt: Date.now() };
    this.rooms.set(roomId, room);

    const bot = a.isBot ? a : b.isBot ? b : null;
    const human = a.isBot ? b : a;
    const isDemo = Boolean(bot) && !human.isBot;

    const stamp = Date.now();
    for (const u of [a, b]) {
      const p = u === a ? b : a;
      u.state = "chat";
      u.roomId = roomId;
      u.partnerId = p.id;
      u.lastPartner = p.id;
      u.lastPartnerAt = stamp;
      u.queueSince = 0;
      this.clearFallback(u);
      this.emitTo(u.id, {
        type: "matched",
        roomId,
        you: { alias: u.alias, anonId: u.anonId },
        partner: this.partnerView(u, p),
        at: stamp,
      });
      this.emitTo(u.id, {
        type: "system",
        text:
          isDemo && u === human
            ? "Demo partner joined — a scripted peer, so you can try the chat."
            : "Partner connected — the line is open.",
      });
    }

    if (isDemo && bot) this.botSay(bot, human);
  }

  /* ── chat ──────────────────────────────────────────────────────────────── */

  private roomOf(u: User): { room: Room; partner: User } | null {
    if (!u.roomId || !u.partnerId) return null;
    const room = this.rooms.get(u.roomId);
    const partner = this.users.get(u.partnerId);
    if (!room || !partner) return null;
    return { room, partner };
  }

  message(userId: string, text: string, cid?: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const ctx = this.roomOf(u);
    if (!ctx) {
      this.emitTo(u.id, { type: "error", message: "You are not in an active chat." });
      return;
    }

    const trimmed = text.replace(/\s+$/, "").slice(0, 500);
    if (!trimmed) return;

    const entry: ChatEntry = {
      id: randomBytes(5).toString("hex"),
      kind: "msg",
      from: u.id,
      text: trimmed,
      ts: Date.now(),
      cid,
    };
    ctx.room.messages.push(entry);
    if (ctx.room.messages.length > 240) ctx.room.messages.shift();

    const view: RelayEvent = { type: "msg", ...this.entryView(u, entry), cid: cid ?? null };
    this.emitTo(u.id, view);
    this.emitTo(ctx.partner.id, {
      type: "msg",
      ...this.entryView(ctx.partner, entry),
    });
    this.emitTo(u.id, { type: "delivered", ids: [entry.id] });
    this.stopTyping(u.id);

    if (ctx.partner.isBot) this.botSay(ctx.partner, u);
  }

  typing(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const now = Date.now();
    if (now - u.lastTypingAt < 1100) return;
    u.lastTypingAt = now;
    const ctx = this.roomOf(u);
    if (!ctx) return;
    this.emitTo(ctx.partner.id, { type: "typing", on: true });
    if (u.typingTimer) clearTimeout(u.typingTimer);
    u.typingTimer = setTimeout(() => this.stopTyping(userId), 4200);
  }

  stopTyping(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    if (u.typingTimer) {
      clearTimeout(u.typingTimer);
      u.typingTimer = null;
    }
    const ctx = this.roomOf(u);
    if (ctx) this.emitTo(ctx.partner.id, { type: "typing", on: false });
    u.lastTypingAt = 0;
  }

  markRead(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const ctx = this.roomOf(u);
    if (ctx) this.emitTo(ctx.partner.id, { type: "read" });
  }

  /** Skip — end this room and immediately re-enter the queue. */
  skip(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const wasDemo = Boolean(u.partnerId && this.users.get(u.partnerId)?.isBot);
    if (u.state === "chat") this.release(u, "skipped");
    if (wasDemo) {
      // A test partner is not a real queue — drop back to the lobby instead of
      // putting the student into a line nobody else is in.
      u.state = "lobby";
      this.emitTo(u.id, { type: "state", state: "lobby" });
      this.broadcastPresence();
      return;
    }
    this.enqueue(userId, u.filter);
  }

  /**
   * Pair the student with a scripted partner so the whole chat experience can
   * be exercised from a single browser window.
   */
  demoMatch(userId: string): void {
    const u = this.users.get(userId);
    if (!u || u.state === "chat") return;
    this.queue = this.queue.filter((id) => id !== userId);
    this.clearFallback(u);

    const anonId = String(Math.floor(1000 + Math.random() * 9000));
    const bot: User = {
      id: `bot-${randomBytes(6).toString("hex")}`,
      token: "",
      rollHash: "demo-partner",
      faculty: "00",
      session: "00",
      alias: `Demo Partner #${anonId}`,
      anonId,
      state: "lobby",
      filter: "any",
      share: false,
      roomId: null,
      partnerId: null,
      lastPartner: null,
      lastPartnerAt: 0,
      blocked: new Set(),
      queueSince: 0,
      lastTypingAt: 0,
      typingTimer: null,
      offlineTimer: null,
      createdAt: Date.now(),
      isBot: true,
    };
    this.users.set(bot.id, bot);
    this.pair(u, bot);
    this.broadcastPresence();
  }

  /* ── scripted partner ──────────────────────────────────────────────────── */

  private botTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
  private botTurn = new Map<string, number>();

  private armBot(bot: User, fn: () => void, delay: number): void {
    const list = this.botTimers.get(bot.id) ?? [];
    const handle = setTimeout(() => {
      const rest = this.botTimers.get(bot.id) ?? [];
      this.botTimers.set(
        bot.id,
        rest.filter((t) => t !== handle),
      );
      fn();
    }, delay);
    list.push(handle);
    this.botTimers.set(bot.id, list);
  }

  private clearBot(bot: User): void {
    for (const t of this.botTimers.get(bot.id) ?? []) clearTimeout(t);
    this.botTimers.delete(bot.id);
    this.botTurn.delete(bot.id);
    this.users.delete(bot.id);
  }

  private botSay(bot: User, human: User): void {
    const alive = () => human.state === "chat" && human.partnerId === bot.id;

    this.emitTo(human.id, { type: "typing", on: true });
    this.armBot(
      bot,
      () => {
        if (!alive()) return;
        const room = human.roomId ? this.rooms.get(human.roomId) : null;
        if (!room) return;

        this.emitTo(human.id, { type: "typing", on: false });

        const turn = this.botTurn.get(bot.id) ?? 0;
        this.botTurn.set(bot.id, turn + 1);
        const entry: ChatEntry = {
          id: randomBytes(5).toString("hex"),
          kind: "msg",
          from: bot.id,
          text: BOT_LINES[turn % BOT_LINES.length],
          ts: Date.now(),
        };
        room.messages.push(entry);
        if (room.messages.length > 240) room.messages.shift();

        this.emitTo(human.id, { type: "msg", ...this.entryView(human, entry) });
        this.emitTo(human.id, { type: "delivered", ids: [entry.id] });
        // the partner "reads" whatever you sent
        this.armBot(bot, () => {
          if (alive()) this.emitTo(human.id, { type: "read" });
        }, 700);
      },
      900 + Math.floor(Math.random() * 700),
    );
  }

  /** End chat — return to the lobby. */
  endChat(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    if (u.state === "chat") this.release(u, "ended");
    u.state = "lobby";
    this.emitTo(userId, { type: "state", state: "lobby" });
    this.broadcastPresence();
  }

  report(userId: string, reason: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const ctx = this.roomOf(u);
    const reportedHash = ctx ? ctx.partner.rollHash : null;
    const room = ctx?.room.id ?? null;

    // fire-and-forget: abuse reporting must never block the chat pipeline
    db.insert(reports)
      .values({
        id: randomBytes(8).toString("hex"),
        reporterHash: u.rollHash,
        reportedHash,
        room,
        reason: reason.slice(0, 500),
      })
      .then(() => undefined)
      .catch(() => undefined);

    if (ctx) {
      u.blocked.add(ctx.partner.rollHash);
      this.release(u, "reported");
    }
    u.state = "lobby";
    this.emitTo(userId, { type: "state", state: "lobby" });
    this.emitTo(userId, {
      type: "notice",
      title: "Report filed",
      body: "Your report was recorded and you were returned to the lobby. That account can no longer be matched with you.",
    });
    this.broadcastPresence();
  }

  private release(u: User, reason: string): void {
    const ctx = this.roomOf(u);
    if (!ctx) {
      u.roomId = null;
      u.partnerId = null;
      return;
    }
    const { room, partner } = ctx;
    this.rooms.delete(room.id);
    room.messages.length = 0; // ephemeral: nothing survives the room

    for (const x of [u, partner]) {
      x.roomId = null;
      x.partnerId = null;
      x.state = "lobby";
      x.queueSince = 0;
    }
    const reasonText =
      reason === "skipped"
        ? "Partner skipped to a new chat."
        : reason === "ended"
          ? "Partner ended the chat."
          : reason === "reported"
            ? "Partner disconnected."
            : reason === "disconnected"
              ? "Partner lost connection."
              : "Partner reconnected.";
    this.emitTo(partner.id, { type: "partner_left", reason, text: reasonText });
    this.emitTo(u.id, { type: "chat_ended", reason });
    u.lastTypingAt = 0;
    this.emitTo(partner.id, { type: "typing", on: false });
    if (partner.isBot) this.clearBot(partner);
  }

  /* ── lifecycle ─────────────────────────────────────────────────────────── */

  private offline(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    if (this.listeners.has(userId)) return;
    this.releaseTransport(userId);
    this.queue = this.queue.filter((id) => id !== userId);
    this.clearFallback(u);
    if (u.state === "chat") this.release(u, "disconnected");
    if (u.typingTimer) clearTimeout(u.typingTimer);
    this.users.delete(u.id);
    this.byToken.delete(u.token);
    this.listeners.delete(userId);
    this.broadcastPresence();
  }

  heartbeat(): void {
    const now = Date.now();
    for (const u of [...this.users.values()]) {
      if (u.isBot) continue; // bots are cleaned up with their room
      if (this.listeners.has(u.id)) continue;
      if (u.offlineTimer) continue;
      if (now - u.createdAt > 60_000) this.offline(u.id);
    }
  }
}

/* ── singleton ────────────────────────────────────────────────────────────── */

const g = globalThis as typeof globalThis & { __pstuRelay?: Relay };
export const relay: Relay = g.__pstuRelay ?? (g.__pstuRelay = new Relay());

if (!g.__pstuRelayHeartbeat) {
  g.__pstuRelayHeartbeat = setInterval(() => relay.heartbeat(), 20_000);
  // Never hold the process open just for housekeeping.
  if (typeof g.__pstuRelayHeartbeat.unref === "function") g.__pstuRelayHeartbeat.unref();
}

declare global {
  // eslint-disable-next-line no-var
  var __pstuRelayHeartbeat: ReturnType<typeof setInterval> | undefined;
}

/** Touch a verified student's record (fire and forget). */
export function touchStudent(
  rollHash: string,
  faculty: string,
  session: string,
  programme?: string,
): void {
  db.insert(verifiedStudents)
    .values({ rollHash, faculty, session, programme })
    .onConflictDoUpdate({
      target: verifiedStudents.rollHash,
      set: { lastSeen: new Date(), faculty, session, programme },
    })
    .then(() => undefined)
    .catch(() => undefined);
}
