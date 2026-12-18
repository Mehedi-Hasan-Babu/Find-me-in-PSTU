/**
 * ─────────────────────────────────────────────────────────────────────────────
 * RELAY ENGINE — Redis-backed presence, matchmaking, and ephemeral 1-on-1 rooms
 * ─────────────────────────────────────────────────────────────────────────────
 * Active state is shared through Upstash Redis with a short TTL. Room contents
 * and queued room events are deleted as soon as a chat ends.
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { randomBytes } from "node:crypto";
import { Redis } from "@upstash/redis";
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
  createdAt: number;
  /** Scripted demo partner—never counted as a real student. */
  isBot?: boolean;
}

interface Invite {
  id: string;
  fromId: string;
  toId: string;
  createdAt: number;
}

type UserSnapshot = Omit<User, "blocked"> & {
  blocked: string[];
};

interface RelaySnapshot {
  version: 1;
  users: UserSnapshot[];
  rooms: Room[];
  queue: string[];
  pollSessions: [string, number][];
  backlog: [string, RelayEvent[]][];
  invites: Invite[];
  inviteByUser: [string, string][];
}

interface RelayOutbox {
  events: Map<string, RelayEvent[]>;
  roomPurges: Map<string, Set<string>>;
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
const RELAY_NAMESPACE = `pstu:relay:${process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development"}`;
const STATE_KEY = `${RELAY_NAMESPACE}:state:v1`;
const LOCK_KEY = `${RELAY_NAMESPACE}:lock:v1`;
const STATE_TTL_SECONDS = 120;
const LOCK_TTL_MS = 15_000;
const LOCK_WAIT_MS = 5_000;

function makeAlias(): { alias: string; anonId: string } {
  const anonId = String(Math.floor(1000 + Math.random() * 9000));
  const handle = HANDLES[Math.floor(Math.random() * HANDLES.length)];
  return { alias: `${handle} #${anonId}`, anonId };
}

/* ── engine ───────────────────────────────────────────────────────────────── */

export class Relay {
  private users = new Map<string, User>();
  private byToken = new Map<string, User>();
  private rooms = new Map<string, Room>();
  private queue: string[] = [];
  private pollSessions = new Map<string, number>();
  private invites = new Map<string, Invite>();
  private inviteByUser = new Map<string, string>();

  exportState(): RelaySnapshot {
    return {
      version: 1,
      users: [...this.users.values()].map(({ blocked, ...user }) => ({ ...user, blocked: [...blocked] })),
      rooms: [...this.rooms.values()],
      queue: this.queue,
      pollSessions: [...this.pollSessions],
      backlog: [...this.backlog],
      invites: [...this.invites.values()],
      inviteByUser: [...this.inviteByUser],
    };
  }

  restoreState(value: unknown): void {
    this.users.clear();
    this.byToken.clear();
    this.rooms.clear();
    this.queue = [];
    this.pollSessions.clear();
    this.backlog.clear();
    this.roomPurges.clear();
    this.invites.clear();
    this.inviteByUser.clear();

    if (value === null || value === undefined) return;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("The shared relay state has an unsupported format.");
    }
    const snapshot = value as RelaySnapshot;
    if (
      snapshot.version !== 1 ||
      !Array.isArray(snapshot.users) ||
      !Array.isArray(snapshot.rooms) ||
      !Array.isArray(snapshot.queue) ||
      !Array.isArray(snapshot.pollSessions) ||
      !Array.isArray(snapshot.backlog) ||
      !Array.isArray(snapshot.invites) ||
      !Array.isArray(snapshot.inviteByUser)
    ) {
      throw new Error("The shared relay state has an unsupported format.");
    }

    for (const user of snapshot.users) {
      const restored: User = {
        ...user,
        blocked: new Set(user.blocked),
      };
      this.users.set(restored.id, restored);
      if (!restored.isBot) this.byToken.set(restored.token, restored);
    }
    for (const room of snapshot.rooms) this.rooms.set(room.id, room);
    this.queue = snapshot.queue;
    this.pollSessions = new Map(snapshot.pollSessions);
    this.backlog = new Map(snapshot.backlog);
    for (const invite of snapshot.invites) {
      this.invites.set(invite.id, invite);
    }
    this.inviteByUser = new Map(snapshot.inviteByUser);
  }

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

  touch(userId: string): boolean {
    const user = this.users.get(userId);
    if (!user || user.isBot) return false;
    const wasConnected = this.isConnected(userId);
    this.pollSessions.set(userId, Date.now());
    user.createdAt = Date.now();
    if (!wasConnected) {
      this.broadcastPresence();
      if (user.state === "queue") this.drain();
    }
    return true;
  }

  pledge(userId: string): boolean {
    const user = this.users.get(userId);
    if (!user || user.isBot) return false;
    user.hasPledged = true;
    return true;
  }

  /* ── shared event outbox ──────────────────────────────────────────────── */

  private backlog = new Map<string, RelayEvent[]>();
  private roomPurges = new Map<string, Set<string>>();

  private emitTo(userId: string, evt: RelayEvent): void {
    const held = this.backlog.get(userId) ?? [];
    held.push(evt);
    while (held.length > 100) held.shift();
    this.backlog.set(userId, held);
  }

  takeOutbox(): RelayOutbox {
    const outbox = { events: this.backlog, roomPurges: this.roomPurges };
    this.backlog = new Map();
    this.roomPurges = new Map();
    return outbox;
  }

  private releaseTransport(userId: string): void {
    this.backlog.delete(userId);
  }

  private isConnected(userId: string): boolean {
    const pollAt = this.pollSessions.get(userId);
    return pollAt !== undefined && Date.now() - pollAt <= 35_000;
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
    const ids = new Set<string>([...this.pollSessions.keys(), ...this.backlog.keys()]);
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
      createdAt: Date.now(),
    };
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
    this.broadcastPresence();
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
        roomId,
        text:
          isDemo && u === human
            ? "Demo partner joined. It uses saved matching replies and isn't a real participant."
            : "Partner connected — the line is open.",
      });
      if (switchingFromDemo.has(u)) {
        this.emitTo(u.id, {
          type: "toast",
          roomId,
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

    const view: RelayEvent = {
      type: "msg",
      ...this.entryView(u, entry),
      cid: cid ?? null,
      roomId: ctx.room.id,
    };
    this.emitTo(u.id, view);
    this.emitTo(ctx.partner.id, {
      type: "msg",
      ...this.entryView(ctx.partner, entry),
      roomId: ctx.room.id,
    });
    this.emitTo(u.id, { type: "delivered", ids: [entry.id], roomId: ctx.room.id });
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
    this.emitTo(ctx.partner.id, { type: "typing", on: true, roomId: ctx.room.id });
  }

  stopTyping(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const ctx = this.roomOf(u);
    if (ctx) this.emitTo(ctx.partner.id, { type: "typing", on: false, roomId: ctx.room.id });
    u.lastTypingAt = 0;
  }

  markRead(userId: string): void {
    const u = this.users.get(userId);
    if (!u) return;
    const ctx = this.roomOf(u);
    if (ctx) this.emitTo(ctx.partner.id, { type: "read", roomId: ctx.room.id });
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
      createdAt: Date.now(),
      isBot: true,
    };
    this.users.set(bot.id, bot);
    this.pair(u, bot);
    this.broadcastPresence();
  }

  /* ── scripted demo partner ─────────────────────────────────────────────── */

  private clearBot(bot: User): void {
    this.users.delete(bot.id);
  }

  private botSay(bot: User, human: User, incomingText?: string): void {
    if (human.state !== "chat" || human.partnerId !== bot.id || !human.roomId) return;
    const room = this.rooms.get(human.roomId);
    if (!room) return;

    const entry: ChatEntry = {
      id: randomBytes(5).toString("hex"),
      kind: "msg",
      from: bot.id,
      text: incomingText ? demoReply(incomingText) : DEMO_WELCOME,
      ts: Date.now(),
    };
    room.messages.push(entry);
    if (room.messages.length > 240) room.messages.shift();

    this.emitTo(human.id, {
      type: "msg",
      ...this.entryView(human, entry),
      roomId: room.id,
    });
    this.emitTo(human.id, { type: "delivered", ids: [entry.id], roomId: room.id });
    this.emitTo(human.id, { type: "read", roomId: room.id });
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
    for (const user of [u.id, partner.id]) {
      const rooms = this.roomPurges.get(user) ?? new Set<string>();
      rooms.add(room.id);
      this.roomPurges.set(user, rooms);
    }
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
    if (this.isConnected(userId)) return;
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
    this.users.delete(u.id);
    this.byToken.delete(u.token);
    this.pollSessions.delete(userId);
    this.releaseTransport(userId);
    this.broadcastPresence();
  }

  heartbeat(): void {
    const now = Date.now();
    for (const invite of this.invites.values()) {
      if (now - invite.createdAt >= INVITE_TTL_MS) this.expireInvite(invite.id);
    }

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
      if (u.lastTypingAt && now - u.lastTypingAt >= 4200) this.stopTyping(u.id);
      if (this.isConnected(u.id)) continue;
      if (now - u.createdAt > DISCONNECT_GRACE_MS) this.offline(u.id);
    }
    if (this.queue.length >= 2) this.drain();
  }
}

/* ── shared, short-lived Redis state ─────────────────────────────────────── */

export class RelayConfigurationError extends Error {}
export class RelayBusyError extends Error {}

let redisClient: Redis | null = null;
const relay = new Relay();
const unlockScript =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end';
const commitScript = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return 0 end
local ttl = tonumber(ARGV[3])
local userCount = tonumber(ARGV[4])
for i = 1, userCount do
  local queueKey = KEYS[i + 2]
  local events = cjson.decode(ARGV[5 + (i - 1) * 2])
  local purges = cjson.decode(ARGV[6 + (i - 1) * 2])
  if #purges > 0 then
    local queued = redis.call("LRANGE", queueKey, 0, -1)
    redis.call("DEL", queueKey)
    for _, raw in ipairs(queued) do
      local event = cjson.decode(raw)
      local remove = false
      for _, roomId in ipairs(purges) do
        if event.roomId == roomId then
          remove = true
          break
        end
      end
      if not remove then redis.call("RPUSH", queueKey, raw) end
    end
  end
  for _, event in ipairs(events) do
    redis.call("RPUSH", queueKey, cjson.encode(event))
  end
  if redis.call("LLEN", queueKey) > 0 then
    redis.call("LTRIM", queueKey, -100, -1)
    redis.call("EXPIRE", queueKey, ttl)
  end
end
redis.call("SET", KEYS[2], ARGV[2], "EX", ttl)
redis.call("DEL", KEYS[1])
return 1
`;
const drainEventsScript = `
local events = redis.call("LRANGE", KEYS[1], 0, -1)
redis.call("DEL", KEYS[1])
return events
`;

function eventQueueKey(userId: string): string {
  return `${RELAY_NAMESPACE}:events:${userId}`;
}

function getRedis(): Redis {
  const url =
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim();
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim();

  if (!url || !token) {
    throw new RelayConfigurationError(
      "Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, or KV_REST_API_URL and KV_REST_API_TOKEN, to enable the shared relay.",
    );
  }
  return (redisClient ??= new Redis({ url, token }));
}

async function acquireLock(client: Redis, lockToken: string): Promise<void> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (Date.now() < deadline) {
    const acquired = await client.set(LOCK_KEY, lockToken, { nx: true, px: LOCK_TTL_MS });
    if (acquired === "OK") return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new RelayBusyError("Relay is busy. Please retry shortly.");
}

export async function withRelay<T>(operation: (relay: Relay) => T | Promise<T>): Promise<T> {
  const client = getRedis();
  const lockToken = randomBytes(18).toString("hex");
  await acquireLock(client, lockToken);
  let lockHeld = true;

  try {
    const stored = await client.get<unknown>(STATE_KEY);
    const snapshot = typeof stored === "string" ? JSON.parse(stored) as unknown : stored;
    relay.restoreState(snapshot);
    relay.heartbeat();
    const result = await operation(relay);
    const outbox = relay.takeOutbox();
    const userIds = new Set([...outbox.events.keys(), ...outbox.roomPurges.keys()]);
    const keys = [LOCK_KEY, STATE_KEY, ...[...userIds].map(eventQueueKey)];
    const args = [
      lockToken,
      JSON.stringify(relay.exportState()),
      String(STATE_TTL_SECONDS),
      String(userIds.size),
    ];
    for (const userId of userIds) {
      args.push(
        JSON.stringify(outbox.events.get(userId) ?? []),
        JSON.stringify([...(outbox.roomPurges.get(userId) ?? [])]),
      );
    }
    const committed = await client.createScript<number>(commitScript).eval(keys, args);
    if (committed !== 1) {
      throw new RelayBusyError("Relay lock expired before the operation could be saved.");
    }
    lockHeld = false;
    return result;
  } finally {
    if (lockHeld) {
      await client.createScript<number>(unlockScript).eval([LOCK_KEY], [lockToken]);
    }
  }
}

export async function drainRelayEvents(userId: string): Promise<RelayEvent[]> {
  const rawEvents = await getRedis()
    .createScript<unknown[]>(drainEventsScript)
    .eval([eventQueueKey(userId)], []);
  return rawEvents.map((event) => {
    const parsed: unknown = typeof event === "string" ? JSON.parse(event) : event;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("The shared relay event queue contains an invalid event.");
    }
    return parsed as RelayEvent;
  });
}

export function relayErrorResponse(error: unknown): Response {
  const message =
    error instanceof RelayConfigurationError || error instanceof RelayBusyError
      ? error.message
      : "The shared relay is temporarily unavailable. Please retry shortly.";
  if (!(error instanceof RelayConfigurationError || error instanceof RelayBusyError)) {
    console.error("[relay] Shared Redis relay operation failed.", error);
  }
  return Response.json(
    { error: message },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
