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
import { randomBytes } from "node:crypto";
import {
  containsProfanity,
  MESSAGE_MODERATION_WARNING,
} from "@/lib/profanityFilter";

export type UserState = "lobby" | "queue" | "chat";

export interface Counts {
  online: number;
  searching: number;
  chatting: number;
}

export interface DirectoryEntry {
  id: string;
  alias: string;
  note: string;
  state: UserState;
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
  alias: string;
  anonId: string;
  note: string;
  hasPledged: boolean;
  state: UserState;
  demoWaiting: boolean;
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
  /** Scripted demo partner—never counted as a real student. */
  isBot?: boolean;
}

interface Invite {
  id: string;
  fromId: string;
  toId: string;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEMO_WELCOME =
  "Hi! I'm the demo partner. I can answer common site questions using saved replies. What would you like to ask?";

const DEMO_REPLY_RULES: { keywords: string[]; reply: string }[] = [
  {
    keywords: ["suicide", "kill myself", "self harm", "hurt myself", "আত্মহত্যা", "নিজেকে আঘাত"],
    reply:
      "I'm sorry you're going through this. I'm only a demo and can't provide emergency support. If you're in immediate danger, contact Bangladesh emergency services at 999 or reach out to someone you trust nearby now.",
  },
  {
    keywords: ["saved", "save", "stored", "store", "privacy", "history", "database", "data", "record", "delete", "সংরক্ষণ", "গোপন", "ডাটা", "তথ্য"],
    reply:
      "Chats are kept only in the active room's memory and cleared when the room ends. This app doesn't save chat transcripts in a database, and demo messages aren't sent to an AI provider.",
  },
  {
    keywords: ["roll", "verify", "verification", "verified", "eligibility", "eligible", "রোল", "যাচাই", "ভেরিফাই"],
    reply:
      "No roll number or faculty details are collected. Choose Find a chat to meet someone anonymously.",
  },
  {
    keywords: ["end", "leave", "exit", "skip", "next", "block", "বের", "শেষ", "ব্লক"],
    reply:
      "Use End chat to return to the lobby, Next to leave this match and find another, or Block and leave to prevent another match with this partner during your session.",
  },
  {
    keywords: ["demo", "ai", "openai", "bot", "human", "real", "robot", "who are you", "what are you", "are you ai", "মানুষ", "আসল", "ডেমো", "রোবট", "এআই"],
    reply:
      "This demo doesn't call an AI model or send messages to an AI provider. I'm a scripted demo partner, not a real student; I match messages to saved keywords and common questions.",
  },
  {
    keywords: ["sad", "stress", "stressed", "worried", "lonely", "anxious", "upset", "depressed", "মন খারাপ", "চিন্তা", "একাকী", "দুশ্চিন্তা", "কষ্ট"],
    reply:
      "I'm sorry things feel difficult. I'm a simple demo, not a therapist, but you can talk with someone you trust. If you feel unsafe, please reach out to a trusted person nearby or emergency services.",
  },
  {
    keywords: ["talk", "conversation", "just chat", "just talk", "কথা"],
    reply:
      "Sure, you can talk here. I'm a scripted demo, so my replies are limited, but I'll try to respond to common topics. What's on your mind?",
  },
  {
    keywords: ["how are you", "how is your", "semester", "exam", "study", "পড়াশোনা", "সেমিস্টার", "পরীক্ষা"],
    reply:
      "I'm a scripted demo, so I don't have my own semester or exams—but I can still chat using saved replies. How are your studies going?",
  },
  {
    keywords: ["find", "start", "match", "matching", "queue", "partner", "chat", "connect", "site", "website", "use", "কিভাবে", "কীভাবে", "খুঁজ", "ম্যাচ", "চ্যাট", "শুরু"],
    reply:
      "Choose Find a chat to wait for someone. A demo partner is optional, and the real queue keeps running while you chat with the demo.",
  },
  {
    keywords: ["hello", "hi", "hey", "salam", "assalamu", "হ্যালো", "হাই", "সালাম"],
    reply:
      "Hi! I can answer common questions about finding a chat, anonymity, privacy, or leaving a conversation. What would you like to know?",
  },
];

function demoReply(message: string): string {
  const normalized = message
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = new Set(normalized.split(" "));

  for (const rule of DEMO_REPLY_RULES) {
    if (
      rule.keywords.some((keyword) =>
        keyword.includes(" ") ? normalized.includes(keyword) : words.has(keyword),
      )
    ) {
      return rule.reply;
    }
  }

  return "I couldn't match that to a saved question. Try asking about finding a chat, anonymity, privacy, or ending a conversation.";
}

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

const DISCONNECT_GRACE_MS = 60_000;
const INVITE_TTL_MS = 30_000;
const NOTE_MAX_LENGTH = 160;

function makeAlias(): { alias: string; anonId: string } {
  const anonId = String(Math.floor(1000 + Math.random() * 9000));
  const handle = HANDLES[Math.floor(Math.random() * HANDLES.length)];
  return { alias: `${handle} #${anonId}`, anonId };
}

/* ── engine ───────────────────────────────────────────────────────────────── */

class Relay {
  private users = new Map<string, User>();
  private byToken = new Map<string, User>();
  private rooms = new Map<string, Room>();
  private queue: string[] = [];
  private listeners = new Map<string, Set<Send>>();
  private pollSessions = new Map<string, number>();
  private invites = new Map<string, Invite>();
  private inviteByUser = new Map<string, string>();

  /* ── accounts ──────────────────────────────────────────────────────────── */

  createSession(): { token: string; user: User } {
    const { alias, anonId } = makeAlias();
    const user: User = {
      id: randomBytes(9).toString("hex"),
      token: randomBytes(24).toString("hex"),
      alias,
      anonId,
      note: "",
      hasPledged: false,
      state: "lobby",
      demoWaiting: false,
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

  hasPledged(userId: string): boolean {
    return this.users.get(userId)?.hasPledged === true;
  }

  pledge(userId: string): boolean {
    const user = this.users.get(userId);
    if (!user || user.isBot) return false;
    user.hasPledged = true;
    return true;
  }

  /* ── presence transport ────────────────────────────────────────────────── */

  attach(userId: string, send: Send): void {
    // The stream now delivers live — don't replay held events on top of `hello`.
    this.releaseTransport(userId);
    this.pollSessions.delete(userId);

    const set = this.listeners.get(userId) ?? new Set<Send>();
    set.add(send);
    this.listeners.set(userId, set);

    const u = this.users.get(userId);
    if (u?.offlineTimer) {
      clearTimeout(u.offlineTimer);
      u.offlineTimer = null;
    }
    if (u) u.createdAt = Date.now();
    this.broadcastPresence();
    if (u?.state === "queue") this.drain();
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
    u.offlineTimer = setTimeout(() => this.offline(userId), DISCONNECT_GRACE_MS);
    this.broadcastPresence();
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
    const wasConnected = this.isConnected(userId);
    this.pollSessions.set(userId, Date.now());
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
    if (!wasConnected) this.broadcastPresence();

    const queued = this.backlog.get(userId);
    if (sync && self) {
      // First poll after a transport switch: replay the whole room state so a
      // stalled stream cannot leave the client believing it is still in the
      // lobby (or missing a partner/messages that arrived while it was blind).
      this.backlog.delete(userId);
      const hello = this.hello(self);
      this.drain();
      return Promise.resolve([hello, ...(queued ?? [])]);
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
      if (this.users.get(userId)?.state === "queue") this.drain();
    });
  }

  detachPoll(userId: string): void {
    const waiter = this.waiters.get(userId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.waiters.delete(userId);
      waiter.resolve([]);
    }
    this.pollSessions.delete(userId);
    if (this.listeners.has(userId)) return;

    const user = this.users.get(userId);
    if (user) {
      if (user.offlineTimer) clearTimeout(user.offlineTimer);
      user.offlineTimer = setTimeout(() => this.offline(userId), DISCONNECT_GRACE_MS);
    }
    this.broadcastPresence();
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

  private isConnected(userId: string): boolean {
    const pollAt = this.pollSessions.get(userId);
    return (
      this.listeners.has(userId) ||
      this.waiters.has(userId) ||
      (pollAt !== undefined && Date.now() - pollAt <= 35_000)
    );
  }

  counts(): Counts {
    const chatting = [...this.rooms.values()].reduce((total, room) => {
      const a = this.users.get(room.a);
      const b = this.users.get(room.b);
      return (
        total +
        Number(Boolean(a && !a.isBot && this.isConnected(a.id))) +
        Number(Boolean(b && !b.isBot && this.isConnected(b.id)))
      );
    }, 0);
    return {
      online: [...this.users.values()].filter((user) => !user.isBot && this.isConnected(user.id))
        .length,
      searching: this.queue.filter((userId) => this.isConnected(userId)).length,
      chatting,
    };
  }

  private directoryFor(userId: string): DirectoryEntry[] {
    return [...this.users.values()]
      .filter(
        (user) =>
          user.id !== userId &&
          !user.isBot &&
          this.isConnected(user.id) &&
          user.note.trim().length > 0 &&
          !containsProfanity(user.note),
      )
      .map(({ id, alias, note, state }) => ({ id, alias, note, state }));
  }

  private inviteView(invite: Invite, userId: string) {
    if (invite.toId === userId) {
      const sender = this.users.get(invite.fromId);
      if (!sender) return null;
      return {
        id: invite.id,
        fromId: sender.id,
        alias: sender.alias,
        note: sender.note,
      };
    }

    const target = this.users.get(invite.toId);
    if (!target) return null;
    return { id: invite.id, targetId: target.id, alias: target.alias };
  }

  private broadcastPresence(): void {
    const evt: RelayEvent = { type: "presence", ...this.counts() };
    const users = [...this.users.values()];
    const ids = new Set<string>([
      ...this.listeners.keys(),
      ...this.waiters.keys(),
      ...this.pollSessions.keys(),
      ...this.backlog.keys(),
    ]);
    for (const id of ids) this.emitTo(id, evt);
    for (const id of ids) {
      const user = this.users.get(id);
      if (!user || user.isBot) continue;
      const directory = users
        .filter(
          (entry) =>
            entry.id !== id &&
            !entry.isBot &&
            this.isConnected(entry.id) &&
            entry.note.trim().length > 0 &&
            !containsProfanity(entry.note),
        )
        .map(({ id: entryId, alias, note, state }) => ({
          id: entryId,
          alias,
          note,
          state,
        }));
      this.emitTo(id, { type: "directory", users: directory });
    }
  }

  hello(user: User): RelayEvent {
    const evt: RelayEvent = {
      type: "hello",
      you: {
        alias: user.alias,
        anonId: user.anonId,
        state: user.state,
      },
      note: user.note,
      users: this.directoryFor(user.id),
      counts: this.counts(),
      queueSince: user.queueSince || null,
    };
    const inviteId = this.inviteByUser.get(user.id);
    const invite = inviteId ? this.invites.get(inviteId) : null;
    if (invite) {
      const view = this.inviteView(invite, user.id);
      if (view) {
        if (invite.toId === user.id) evt.incomingInvite = view;
        else evt.outgoingInvite = view;
      }
    }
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

  setNote(userId: string, value: string): string | null {
    const user = this.users.get(userId);
    if (!user || user.isBot) return null;

    const note = value
      .replace(/[\u0000-\u001F\u007F]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, NOTE_MAX_LENGTH);
    if (containsProfanity(note)) return null;

    user.note = note;
    if (!note) this.cancelPendingInvite(userId);
    this.emitTo(userId, { type: "note_updated", note: user.note });
    this.broadcastPresence();
    return user.note;
  }

  sendInvite(fromId: string, toId: string): string | null {
    const from = this.users.get(fromId);
    const target = this.users.get(toId);
    if (!from || !target || from.isBot || target.isBot || fromId === toId) {
      return "That person is no longer available.";
    }
    if (!this.isConnected(fromId) || !this.isConnected(toId)) {
      return "That person is no longer connected.";
    }
    if (!target.note.trim() || containsProfanity(target.note)) {
      return "That person is no longer sharing a note.";
    }
    if (from.state === "chat" || from.roomId) return "You are already in a chat.";
    if (target.state === "chat" || target.roomId) return "That person is already in a chat.";
    if (!this.compatible(from, target)) return "You cannot invite this person.";
    if (this.inviteByUser.has(fromId)) return "You already have a pending invite.";
    if (this.inviteByUser.has(toId)) return "That person already has a pending invite.";

    const invite: Invite = {
      id: randomBytes(9).toString("hex"),
      fromId,
      toId,
      timer: null,
    };
    invite.timer = setTimeout(() => this.expireInvite(invite.id), INVITE_TTL_MS);
    if (typeof invite.timer.unref === "function") invite.timer.unref();
    this.invites.set(invite.id, invite);
    this.inviteByUser.set(fromId, invite.id);
    this.inviteByUser.set(toId, invite.id);

    this.emitTo(fromId, {
      type: "invite_sent",
      invite: { id: invite.id, targetId: target.id, alias: target.alias },
    });
    this.emitTo(toId, {
      type: "invite_received",
      invite: { id: invite.id, fromId: from.id, alias: from.alias, note: from.note },
    });
    return null;
  }

  respondInvite(userId: string, inviteId: string, accept: boolean): string | null {
    const invite = this.invites.get(inviteId);
    if (!invite || invite.toId !== userId) return "That invite is no longer available.";

    this.clearInvite(invite);
    const sender = this.users.get(invite.fromId);
    const recipient = this.users.get(invite.toId);

    if (!accept) {
      this.emitTo(invite.fromId, { type: "invite_declined", inviteId });
      this.emitTo(invite.toId, { type: "invite_resolved", inviteId });
      return null;
    }

    if (
      !sender ||
      !recipient ||
      !this.isConnected(sender.id) ||
      !this.isConnected(recipient.id) ||
      !recipient.note.trim() ||
      containsProfanity(recipient.note) ||
      sender.state === "chat" ||
      recipient.state === "chat" ||
      sender.roomId ||
      recipient.roomId ||
      !this.compatible(sender, recipient)
    ) {
      this.emitTo(invite.fromId, { type: "invite_unavailable", inviteId });
      this.emitTo(invite.toId, { type: "invite_resolved", inviteId });
      return "The other person is no longer available.";
    }

    this.queue = this.queue.filter((id) => id !== sender.id && id !== recipient.id);
    sender.demoWaiting = false;
    recipient.demoWaiting = false;
    sender.queueSince = 0;
    recipient.queueSince = 0;
    this.pair(sender, recipient);
    this.broadcastPresence();
    return null;
  }

  cancelInvite(userId: string, inviteId: string): void {
    const invite = this.invites.get(inviteId);
    if (!invite || (invite.fromId !== userId && invite.toId !== userId)) return;

    this.clearInvite(invite);
    const otherId = invite.fromId === userId ? invite.toId : invite.fromId;
    this.emitTo(userId, { type: "invite_resolved", inviteId });
    this.emitTo(otherId, { type: "invite_cancelled", inviteId });
  }

  private clearInvite(invite: Invite): void {
    if (invite.timer) clearTimeout(invite.timer);
    this.invites.delete(invite.id);
    if (this.inviteByUser.get(invite.fromId) === invite.id) {
      this.inviteByUser.delete(invite.fromId);
    }
    if (this.inviteByUser.get(invite.toId) === invite.id) {
      this.inviteByUser.delete(invite.toId);
    }
  }

  private expireInvite(inviteId: string): void {
    const invite = this.invites.get(inviteId);
    if (!invite) return;

    this.clearInvite(invite);
    this.emitTo(invite.fromId, { type: "invite_expired", inviteId });
    this.emitTo(invite.toId, { type: "invite_resolved", inviteId });
  }

  private cancelPendingInvite(userId: string): void {
    const inviteId = this.inviteByUser.get(userId);
    const invite = inviteId ? this.invites.get(inviteId) : null;
    if (!invite) return;

    this.clearInvite(invite);
    const otherId = invite.fromId === userId ? invite.toId : invite.fromId;
    this.emitTo(userId, { type: "invite_resolved", inviteId: invite.id });
    this.emitTo(otherId, { type: "invite_unavailable", inviteId: invite.id });
  }

  private partnerView(me: User, p: User): Record<string, unknown> {
    return {
      alias: p.alias,
      anonId: p.anonId,
      isDemo: Boolean(p.isBot),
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

  enqueue(userId: string): void {
    const u = this.users.get(userId);
    if (!u || (u.state === "chat" && !u.demoWaiting)) return;
    if (u.state !== "queue") {
      u.state = "queue";
      u.queueSince = Date.now();
      if (!this.queue.includes(userId)) this.queue.push(userId);
      this.emitTo(userId, { type: "queue_joined", since: u.queueSince });
    }
    this.drain();
  }

  cancelQueue(userId: string): void {
    const u = this.users.get(userId);
    if (!u || u.state !== "queue") return;
    this.queue = this.queue.filter((id) => id !== userId);
    u.state = "lobby";
    u.queueSince = 0;
    this.emitTo(userId, { type: "queue_cancelled" });
    this.broadcastPresence();
  }

  private compatible(a: User, b: User): boolean {
    return !a.blocked.has(b.id) && !b.blocked.has(a.id);
  }

  /** FIFO pairing: earliest possible compatible pair, repeat-pair avoidance. */
  private drain(): void {
    for (let guard = 0; guard < 64; guard++) {
      this.queue = this.queue.filter((id) => {
        const user = this.users.get(id);
        return user?.state === "queue" || (user?.state === "chat" && user.demoWaiting);
      });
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
          if (
            !a ||
            !b ||
            !this.isConnected(a.id) ||
            !this.isConnected(b.id) ||
            !this.compatible(a, b)
          ) {
            continue;
          }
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
    // Re-arm the queue so a repeat-pair penalty cannot leave participants stalled.
    if (this.queue.filter((userId) => this.isConnected(userId)).length >= 2) {
      this.scheduleDrain(6500);
    }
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
    this.cancelPendingInvite(a.id);
    this.cancelPendingInvite(b.id);
    const switchingFromDemo = new Set(
      [a, b].filter((u) => u.demoWaiting && u.state === "chat"),
    );
    for (const user of switchingFromDemo) {
      this.release(user, "switched");
      user.demoWaiting = false;
    }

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
      if (!switchingFromDemo.has(u)) u.queueSince = 0;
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
            ? "Demo partner joined. It uses saved matching replies and isn't a real participant."
            : "Partner connected — the line is open.",
      });
      if (switchingFromDemo.has(u)) {
        this.emitTo(u.id, {
          type: "toast",
          message: "A real person is ready — connecting you now…",
        });
      }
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
    if (containsProfanity(trimmed)) {
      this.emitTo(u.id, { type: "error", message: MESSAGE_MODERATION_WARNING });
      return;
    }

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
    if (ctx.partner.isBot) this.botSay(ctx.partner, u, trimmed);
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
    const wasWaiting = u.demoWaiting;
    const queueSince = u.queueSince;
    if (u.state === "chat") this.release(u, "skipped");
    if (wasDemo && wasWaiting) {
      u.demoWaiting = false;
      u.state = "queue";
      u.queueSince = queueSince || Date.now();
      if (!this.queue.includes(userId)) this.queue.push(userId);
      this.emitTo(userId, { type: "queue_joined", since: u.queueSince });
      this.drain();
      return;
    }
    this.enqueue(userId);
  }

  /**
   * Pair the student with a scripted demo partner so the chat can be tried from
   * a single browser window.
   */
  demoMatch(userId: string): void {
    const u = this.users.get(userId);
    if (!u || u.state === "chat") return;
    const wasWaiting = u.state === "queue" && this.queue.includes(userId);
    if (wasWaiting) {
      u.demoWaiting = true;
    } else {
      this.queue = this.queue.filter((id) => id !== userId);
      u.demoWaiting = false;
    }

    const anonId = String(Math.floor(1000 + Math.random() * 9000));
    const bot: User = {
      id: `bot-${randomBytes(6).toString("hex")}`,
      token: "",
      alias: `Demo Partner #${anonId}`,
      anonId,
      note: "",
      hasPledged: false,
      state: "lobby",
      demoWaiting: false,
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

  /* ── scripted demo partner ─────────────────────────────────────────────── */

  private botTimers = new Map<string, ReturnType<typeof setTimeout>[]>();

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
    this.users.delete(bot.id);
  }

  private botSay(bot: User, human: User, incomingText?: string): void {
    const alive = () => human.state === "chat" && human.partnerId === bot.id;

    this.emitTo(human.id, { type: "typing", on: true });
    this.armBot(
      bot,
      () => {
        if (!alive()) return;
        const room = human.roomId ? this.rooms.get(human.roomId) : null;
        if (!room) return;

        this.emitTo(human.id, { type: "typing", on: false });

        const entry: ChatEntry = {
          id: randomBytes(5).toString("hex"),
          kind: "msg",
          from: bot.id,
          text: incomingText ? demoReply(incomingText) : DEMO_WELCOME,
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
    if (u.demoWaiting) {
      this.queue = this.queue.filter((id) => id !== userId);
      u.demoWaiting = false;
      u.queueSince = 0;
    }
    if (u.state === "chat") this.release(u, "ended");
    u.state = "lobby";
    this.emitTo(userId, { type: "state", state: "lobby" });
    this.broadcastPresence();
  }

  block(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const ctx = this.roomOf(u);

    if (u.demoWaiting) {
      this.queue = this.queue.filter((id) => id !== userId);
      u.demoWaiting = false;
      u.queueSince = 0;
    }
    if (ctx) {
      u.blocked.add(ctx.partner.id);
      this.release(u, "blocked");
    }
    u.state = "lobby";
    this.emitTo(userId, { type: "state", state: "lobby" });
    this.emitTo(userId, {
      type: "notice",
      title: "Partner blocked",
      body: "You were returned to the lobby. This block lasts for your current session; no report or chat data was saved.",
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
    this.releaseTransport(u.id);
    this.releaseTransport(partner.id);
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
          : reason === "blocked"
            ? "Partner blocked you."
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
    if (this.isConnected(userId)) {
      if (u.offlineTimer) clearTimeout(u.offlineTimer);
      u.offlineTimer = null;
      return;
    }
    this.removeUser(u, "disconnected");
  }

  /** End a session immediately instead of waiting for the disconnect grace period. */
  leave(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    this.removeUser(u, "ended");
  }

  private removeUser(u: User, reason: string): void {
    const userId = u.id;
    this.cancelPendingInvite(userId);
    this.releaseTransport(userId);
    this.queue = this.queue.filter((id) => id !== userId);
    u.demoWaiting = false;
    if (u.state === "chat") this.release(u, reason);
    if (u.typingTimer) clearTimeout(u.typingTimer);
    if (u.offlineTimer) clearTimeout(u.offlineTimer);
    this.users.delete(u.id);
    this.byToken.delete(u.token);
    this.listeners.delete(userId);
    this.pollSessions.delete(userId);
    this.releaseTransport(userId);
    this.broadcastPresence();
  }

  heartbeat(): void {
    const now = Date.now();
    let presenceChanged = false;
    for (const [userId, polledAt] of this.pollSessions) {
      if (now - polledAt > 35_000) {
        this.pollSessions.delete(userId);
        presenceChanged = true;
      }
    }
    if (presenceChanged) this.broadcastPresence();

    for (const u of [...this.users.values()]) {
      if (u.isBot) continue; // bots are cleaned up with their room
      if (this.isConnected(u.id)) continue;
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
