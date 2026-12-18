"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

export type Phase = "auth" | "lobby" | "queue" | "chat";

export interface You {
  alias: string;
  anonId: string;
}

export interface Partner {
  alias: string;
  anonId: string;
  isDemo?: boolean;
}

export interface Msg {
  id: string;
  kind: "msg" | "sys";
  text: string;
  ts: number;
  mine: boolean;
  state?: "sent" | "delivered" | "read";
}

export interface Counts {
  online: number;
  searching: number;
  chatting: number;
}

export interface DirectoryUser {
  id: string;
  alias: string;
  note: string;
  state: Exclude<Phase, "auth">;
}

export interface IncomingInvite {
  id: string;
  fromId: string;
  alias: string;
  note: string;
}

export interface OutgoingInvite {
  id: string;
  targetId: string;
  alias: string;
}

export interface Notice {
  title: string;
  body: string;
}

export interface State {
  phase: Phase;
  token: string | null;
  you: You | null;
  partner: Partner | null;
  messages: Msg[];
  typing: boolean;
  counts: Counts;
  queueSince: number | null;
  demoOfferVisible: boolean;
  demoOfferDismissed: boolean;
  partnerLeft: string | null;
  toast: string | null;
  notice: Notice | null;
  error: string | null;
  connected: boolean;
  roomId: string | null;
  note: string;
  directory: DirectoryUser[];
  incomingInvite: IncomingInvite | null;
  outgoingInvite: OutgoingInvite | null;
}

const EMPTY: State = {
  phase: "auth",
  token: null,
  you: null,
  partner: null,
  messages: [],
  typing: false,
  counts: { online: 0, searching: 0, chatting: 0 },
  queueSince: null,
  demoOfferVisible: false,
  demoOfferDismissed: false,
  partnerLeft: null,
  toast: null,
  notice: null,
  error: null,
  // Optimistic: the buttons must not be greyed out during the first handshake.
  connected: true,
  roomId: null,
  note: "",
  directory: [],
  incomingInvite: null,
  outgoingInvite: null,
};

type Action =
  | { type: "restore"; token: string; you: You }
  | { type: "auth"; token: string; you: You }
  | {
      type: "hello";
      you: You;
      counts: Counts;
      partner?: Partner;
      messages?: Msg[];
      roomId?: string;
      queueSince?: number | null;
      note?: string;
      users?: DirectoryUser[];
      incomingInvite?: IncomingInvite;
      outgoingInvite?: OutgoingInvite;
    }
  | { type: "presence"; counts: Counts }
  | { type: "directory"; users: DirectoryUser[] }
  | { type: "note"; note: string }
  | { type: "queue_joined"; since: number }
  | { type: "demo_offer" }
  | { type: "dismiss_demo_offer" }
  | { type: "queue_cancelled" }
  | { type: "matched"; partner: Partner; roomId: string; you: You | null }
  | { type: "system"; text: string }
  | { type: "msg"; msg: Msg }
  | { type: "delivered"; ids: string[] }
  | { type: "read" }
  | { type: "typing"; on: boolean }
  | { type: "partner_left"; text: string }
  | { type: "dismiss_partner_left" }
  | { type: "chat_ended" }
  | { type: "state"; state: Phase }
  | { type: "notice"; title: string; body: string }
  | { type: "dismiss_notice" }
  | { type: "toast"; message: string }
  | { type: "dismiss_toast" }
  | { type: "invite_sent"; invite: OutgoingInvite }
  | { type: "invite_received"; invite: IncomingInvite }
  | { type: "invite_cleared"; message?: string }
  | { type: "error"; message: string | null }
  | { type: "connected"; on: boolean }
  | { type: "logout" };

let sysSeq = 0;

function sysEntry(text: string): Msg {
  sysSeq += 1;
  return { id: `sys-${sysSeq}`, kind: "sys", text, ts: Date.now(), mine: false };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "restore":
      return { ...state, token: action.token, you: action.you, phase: "lobby" };
    case "auth":
      return {
        ...EMPTY,
        token: action.token,
        you: action.you,
        phase: "lobby",
        counts: state.counts,
        connected: state.connected,
      };
    case "hello": {
      const merged: You = state.you ? { ...state.you, ...action.you } : action.you;
      const keepEndedChat =
        state.phase === "chat" && Boolean(state.partner) && !action.partner && !action.queueSince;
      const next: State = {
        ...state,
        you: merged,
        counts: action.counts,
        partner: action.partner ?? (keepEndedChat ? state.partner : null),
        messages: action.messages ?? (keepEndedChat ? state.messages : []),
        roomId: action.roomId ?? (keepEndedChat ? state.roomId : null),
        note: action.note ?? state.note,
        directory: action.users ?? [],
        incomingInvite: action.incomingInvite ?? null,
        outgoingInvite: action.outgoingInvite ?? null,
        connected: true,
        error: null,
        demoOfferVisible: false,
        partnerLeft: keepEndedChat
          ? state.partnerLeft ?? "Your partner left the chat."
          : null,
      };
      if (action.partner) next.phase = "chat";
      else if (action.queueSince) {
        next.phase = "queue";
        next.queueSince = action.queueSince;
        next.demoOfferDismissed = false;
      } else if (keepEndedChat) {
        next.phase = "chat";
      } else next.phase = "lobby";
      return next;
    }
    case "presence":
      return { ...state, counts: action.counts };
    case "directory":
      return { ...state, directory: action.users };
    case "note":
      return { ...state, note: action.note };
    case "queue_joined":
      return {
        ...state,
        phase: "queue",
        queueSince: action.since,
        partner: null,
        roomId: null,
        messages: [],
        typing: false,
        demoOfferVisible: false,
        demoOfferDismissed: false,
        partnerLeft: null,
        error: null,
      };
    case "demo_offer":
      return state.phase === "queue" && !state.demoOfferDismissed
        ? { ...state, demoOfferVisible: true }
        : state;
    case "dismiss_demo_offer":
      return { ...state, demoOfferVisible: false, demoOfferDismissed: true };
    case "queue_cancelled":
      return {
        ...state,
        phase: "lobby",
        queueSince: null,
        demoOfferVisible: false,
        demoOfferDismissed: false,
      };
    case "matched":
      return {
        ...state,
        phase: "chat",
        partner: action.partner,
        roomId: action.roomId,
        queueSince: null,
        typing: false,
        messages: [],
        error: null,
        demoOfferVisible: false,
        demoOfferDismissed: false,
        partnerLeft: null,
        toast: null,
        incomingInvite: null,
        outgoingInvite: null,
      };
    case "system": {
      const entry = sysEntry(action.text);
      return { ...state, messages: [...state.messages, entry].slice(-240) };
    }
    case "msg": {
      const m = action.msg;
      const idx = state.messages.findIndex((x) => x.id === m.id);
      if (idx >= 0) {
        const copy = state.messages.slice();
        copy[idx] = { ...copy[idx], ...m };
        return { ...state, messages: copy };
      }
      return { ...state, messages: [...state.messages, m].slice(-240) };
    }
    case "delivered":
      return {
        ...state,
        messages: state.messages.map((m) =>
          action.ids.includes(m.id) && m.mine && m.state !== "read"
            ? { ...m, state: "delivered" }
            : m,
        ),
      };
    case "read":
      return {
        ...state,
        messages: state.messages.map((m) => (m.mine ? { ...m, state: "read" } : m)),
      };
    case "typing":
      return { ...state, typing: action.on };
    case "partner_left":
      return {
        ...state,
        typing: false,
        demoOfferVisible: false,
        demoOfferDismissed: false,
        partnerLeft: action.text,
        toast: null,
        incomingInvite: null,
        outgoingInvite: null,
      };
    case "dismiss_partner_left":
      return {
        ...state,
        phase: "lobby",
        partner: null,
        roomId: null,
        typing: false,
        messages: [],
        queueSince: null,
        partnerLeft: null,
      };
    case "chat_ended":
      return {
        ...state,
        phase: "lobby",
        partner: null,
        roomId: null,
        queueSince: null,
        typing: false,
        messages: [],
        demoOfferVisible: false,
        demoOfferDismissed: false,
        partnerLeft: null,
        toast: null,
        incomingInvite: null,
        outgoingInvite: null,
      };
    case "state":
      return { ...state, phase: action.state, queueSince: action.state === "queue" ? state.queueSince : null };
    case "notice":
      return { ...state, notice: { title: action.title, body: action.body } };
    case "dismiss_notice":
      return { ...state, notice: null };
    case "toast":
      return { ...state, toast: action.message };
    case "dismiss_toast":
      return { ...state, toast: null };
    case "invite_sent":
      return { ...state, outgoingInvite: action.invite, error: null };
    case "invite_received":
      return { ...state, incomingInvite: action.invite, error: null };
    case "invite_cleared":
      return {
        ...state,
        incomingInvite: null,
        outgoingInvite: null,
        toast: action.message ?? state.toast,
      };
    case "error":
      return { ...state, error: action.message };
    case "connected":
      return { ...state, connected: action.on };
    case "logout":
      return { ...EMPTY, counts: state.counts, connected: false };
    default:
      return state;
  }
}

const KEY_TOKEN = "pstu.token";
const KEY_YOU = "pstu.you";

export function useRelay() {
  const [state, dispatch] = useReducer(reducer, EMPTY);
  const [restored, setRestored] = useState(false);
  const tokenRef = useRef<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const typingClear = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingPost = useRef(0);
  const readPending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const reconnect = useCallback(() => setStreamNonce((n) => n + 1), []);
  /** Which uplink is carrying events: native SSE, or the long-poll fallback. */
  const [transport, setTransport] = useState<"sse" | "poll">("sse");
  const countsRef = useRef<Counts>({ online: 0, searching: 0, chatting: 0 });

  useEffect(() => {
    countsRef.current = state.counts;
  }, [state.counts]);

  useEffect(() => {
    if (state.phase !== "queue" || !state.queueSince || state.demoOfferDismissed) return;
    const remaining = Math.max(0, 5000 - (Date.now() - state.queueSince));
    const timer = window.setTimeout(() => dispatch({ type: "demo_offer" }), remaining);
    return () => window.clearTimeout(timer);
  }, [state.phase, state.queueSince, state.demoOfferDismissed]);

  useEffect(() => {
    if (!state.toast) return;
    const timer = window.setTimeout(() => dispatch({ type: "dismiss_toast" }), 3200);
    return () => window.clearTimeout(timer);
  }, [state.toast]);

  useEffect(() => {
    tokenRef.current = state.token;
  }, [state.token]);

  const post = useCallback(async (body: Record<string, unknown>) => {
    const token = tokenRef.current;
    if (!token) return null;
    try {
      const res = await fetch("/api/relay", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        if (res.status === 401) {
          try {
            sessionStorage.removeItem(KEY_TOKEN);
            sessionStorage.removeItem(KEY_YOU);
          } catch { /* ignore */ }
          dispatch({ type: "logout" });
          dispatch({
            type: "notice",
            title: "Session restarted",
            body: "Your previous in-memory chat session ended. A new anonymous session is starting.",
          });
        } else if (data.error) {
          dispatch({ type: "error", message: String(data.error) });
        }
        return null;
      }
      return data;
    } catch {
      dispatch({ type: "error", message: "Could not reach the relay. Check your connection." });
      return null;
    }
  }, []);

  /* ── one handler, shared by both transports ──────────────────────────── */
  const handleEvent = useCallback(
    (evt: Record<string, unknown>) => {
      const t = evt.type as string | undefined;

      switch (t) {
        case "hello":
          dispatch({
            type: "hello",
            you: evt.you as You,
            counts: (evt.counts as Counts) ?? countsRef.current,
            partner: evt.partner as Partner | undefined,
            messages: evt.messages as Msg[] | undefined,
            roomId: evt.roomId as string | undefined,
            queueSince: (evt.queueSince as number | null) ?? null,
            note: String(evt.note ?? ""),
            users: (evt.users as DirectoryUser[]) ?? [],
            incomingInvite: evt.incomingInvite as IncomingInvite | undefined,
            outgoingInvite: evt.outgoingInvite as OutgoingInvite | undefined,
          });
          break;
        case "presence":
          dispatch({ type: "presence", counts: evt as unknown as Counts });
          break;
        case "directory":
          dispatch({ type: "directory", users: (evt.users as DirectoryUser[]) ?? [] });
          break;
        case "note_updated":
          dispatch({ type: "note", note: String(evt.note ?? "") });
          break;
        case "queue_joined":
          dispatch({
            type: "queue_joined",
            since: (evt.since as number) ?? Date.now(),
          });
          break;
        case "queue_cancelled":
          dispatch({ type: "queue_cancelled" });
          break;
        case "matched":
          dispatch({
            type: "matched",
            partner: evt.partner as Partner,
            roomId: String(evt.roomId ?? ""),
            you: (evt.you as You) ?? null,
          });
          break;
        case "system":
          dispatch({ type: "system", text: String(evt.text ?? "") });
          break;
        case "msg": {
          const mine = Boolean(evt.mine);
          dispatch({
            type: "msg",
            msg: {
              id: String(evt.id),
              kind: (evt.kind as "msg" | "sys") ?? "msg",
              text: String(evt.text ?? ""),
              ts: Number(evt.ts ?? Date.now()),
              mine,
              state: mine ? "sent" : undefined,
            },
          });
          if (!mine && document.visibilityState === "visible") {
            if (readPending.current) clearTimeout(readPending.current);
            readPending.current = setTimeout(() => post({ type: "read" }), 700);
          }
          break;
        }
        case "delivered":
          dispatch({ type: "delivered", ids: (evt.ids as string[]) ?? [] });
          break;
        case "read":
          dispatch({ type: "read" });
          break;
        case "typing": {
          const on = Boolean(evt.on);
          dispatch({ type: "typing", on });
          if (typingClear.current) clearTimeout(typingClear.current);
          if (on) typingClear.current = setTimeout(() => dispatch({ type: "typing", on: false }), 5000);
          break;
        }
        case "partner_left": {
          dispatch({ type: "partner_left", text: String(evt.text ?? "Your partner left the chat.") });
          break;
        }
        case "chat_ended":
          dispatch({ type: "chat_ended" });
          break;
        case "state":
          dispatch({ type: "state", state: evt.state as Phase });
          break;
        case "notice":
          dispatch({ type: "notice", title: String(evt.title ?? ""), body: String(evt.body ?? "") });
          break;
        case "toast":
          dispatch({ type: "toast", message: String(evt.message ?? "") });
          break;
        case "invite_sent":
          dispatch({ type: "invite_sent", invite: evt.invite as OutgoingInvite });
          break;
        case "invite_received":
          dispatch({ type: "invite_received", invite: evt.invite as IncomingInvite });
          break;
        case "invite_declined":
          dispatch({ type: "invite_cleared", message: "Your chat invite was declined." });
          break;
        case "invite_unavailable":
          dispatch({ type: "invite_cleared", message: "That person is no longer available." });
          break;
        case "invite_expired":
          dispatch({ type: "invite_cleared", message: "Your chat invite expired." });
          break;
        case "invite_cancelled":
          dispatch({ type: "invite_cleared", message: "The chat invite was cancelled." });
          break;
        case "invite_resolved":
          dispatch({ type: "invite_cleared" });
          break;
        case "error":
          dispatch({ type: "error", message: String(evt.message ?? "Relay error.") });
          break;
        default:
          break;
      }
    },
    [post],
  );

  /* ── SSE uplink, with an automatic long-poll fallback ───────────────── */
  useEffect(() => {
    const token = state.token;
    if (!token || transport === "poll") {
      esRef.current?.close();
      esRef.current = null;
      return;
    }

    let cancelled = false;
    const openedAt = Date.now();
    let lastEvent = 0;
    const es = new EventSource(`/api/relay/stream?token=${encodeURIComponent(token)}`);
    esRef.current = es;

    const fallBack = () => {
      if (!cancelled) setTransport("poll");
    };

    es.onopen = () => dispatch({ type: "connected", on: true });
    es.onerror = () => {
      if (cancelled) return;
      dispatch({ type: "connected", on: false });
      // A dead stream (proxy buffering, blocked SSE, 4xx/5xx) must never
      // destroy the session — switch transport instead of logging out.
      if (es.readyState === EventSource.CLOSED) fallBack();
    };
    es.onmessage = (ev) => {
      lastEvent = Date.now();
      let evt: Record<string, unknown>;
      try {
        evt = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        return;
      }
      handleEvent(evt);
    };

    // Liveness is judged on EVENTS RECEIVED, not on the socket opening: an
    // intermediary can accept the request, send 200 headers, and then buffer
    // the body forever — which looks "connected" while delivering nothing.
    // The server pings every 12s, so a healthy stream never trips this.
    const watchdog = setInterval(() => {
      if (cancelled) return;
      const since = lastEvent || openedAt;
      const idle = Date.now() - since;
      if (idle > (lastEvent ? 32_000 : 8_000)) fallBack();
    }, 4_000);

    return () => {
      cancelled = true;
      clearInterval(watchdog);
      es.close();
      if (esRef.current === es) esRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.token, streamNonce, transport, handleEvent]);

  /* ── long-poll transport ─────────────────────────────────────────────── */
  useEffect(() => {
    const token = state.token;
    if (!token || transport !== "poll") return;

    let alive = true;
    let delay = 0;
    let first = true;
    let sleepTimer: number | null = null;
    let resolveSleep: (() => void) | null = null;
    let pollController: AbortController | null = null;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        resolveSleep = resolve;
        sleepTimer = window.setTimeout(() => {
          sleepTimer = null;
          resolveSleep = null;
          resolve();
        }, ms);
      });

    void (async () => {
      while (alive) {
        if (delay) await sleep(delay);
        if (!alive) return;
        const controller = new AbortController();
        pollController = controller;
        try {
          const res = await fetch("/api/relay", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${tokenRef.current ?? token}`,
            },
            // `sync` on the first poll replays the room state, so anything that
            // happened while a stalled stream was blind is recovered at once.
            body: JSON.stringify({ type: "poll", timeout: 20000, sync: first }),
            cache: "no-store",
            signal: controller.signal,
          });
          if (res.status === 401) {
            try {
              sessionStorage.removeItem(KEY_TOKEN);
              sessionStorage.removeItem(KEY_YOU);
            } catch {
              /* ignore */
            }
            dispatch({ type: "logout" });
            dispatch({
              type: "notice",
              title: "Session restarted",
              body: "Your previous in-memory chat session ended. A new anonymous session is starting.",
            });
            return;
          }
          if (!res.ok) throw new Error(`poll ${res.status}`);
          const data = (await res.json()) as { events?: Record<string, unknown>[] };
          if (!alive) return;
          delay = data.events?.length ? 0 : 1500;
          first = false;
          dispatch({ type: "connected", on: true });
          for (const evt of data.events ?? []) handleEvent(evt);
        } catch {
          if (!alive) return;
          dispatch({ type: "connected", on: false });
          delay = 3000;
        } finally {
          if (pollController === controller) pollController = null;
        }
      }
    })();

    return () => {
      alive = false;
      if (sleepTimer !== null) window.clearTimeout(sleepTimer);
      sleepTimer = null;
      resolveSleep?.();
      resolveSleep = null;
      pollController?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.token, transport, handleEvent]);

  /* ── restore an existing session after a refresh ────────────────────── */
  useEffect(() => {
    try {
      const token = sessionStorage.getItem(KEY_TOKEN);
      const raw = sessionStorage.getItem(KEY_YOU);
      if (token && raw) {
        dispatch({ type: "restore", token, you: JSON.parse(raw) as You });
      }
    } catch { /* ignore */ }
    const timer = window.setTimeout(() => setRestored(true), 0);
    return () => window.clearTimeout(timer);
  }, []);

  /* ── actions ────────────────────────────────────────────────────────── */
  const startGuest = useCallback(async () => {
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "guest" }),
      cache: "no-store",
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(data.error ?? "Could not start an anonymous session."));

    const token = String(data.token);
    const you = data.you as You;
    try {
      sessionStorage.setItem(KEY_TOKEN, token);
      sessionStorage.setItem(KEY_YOU, JSON.stringify(you));
    } catch { /* ignore */ }
    dispatch({ type: "auth", token, you });
    return { token, you };
  }, []);

  const findChat = useCallback(() => post({ type: "queue" }), [post]);
  const cancelQueue = useCallback(() => post({ type: "cancel_queue" }), [post]);
  const demo = useCallback(() => post({ type: "demo" }), [post]);
  const pledge = useCallback(() => post({ type: "pledge" }), [post]);
  const setNote = useCallback((note: string) => post({ type: "note", note }), [post]);
  const inviteUser = useCallback((targetId: string) => post({ type: "invite", targetId }), [post]);
  const respondInvite = useCallback(
    (inviteId: string, accept: boolean) => post({ type: "respond_invite", inviteId, accept }),
    [post],
  );
  const cancelInvite = useCallback(
    (inviteId: string) => post({ type: "cancel_invite", inviteId }),
    [post],
  );
  const skip = useCallback(() => post({ type: "next" }), [post]);
  const endChat = useCallback(() => post({ type: "end" }), [post]);
  const blockPartner = useCallback(() => post({ type: "block" }), [post]);

  const send = useCallback(
    (text: string) => {
      const trimmed = text.slice(0, 500).trim();
      if (!trimmed) return;
      lastTypingPost.current = 0;
      void post({ type: "message", text: trimmed, cid: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}` });
    },
    [post],
  );

  const pingTyping = useCallback(() => {
    const now = Date.now();
    if (now - lastTypingPost.current < 1200) return;
    lastTypingPost.current = now;
    void post({ type: "typing" });
  }, [post]);

  const dismissNotice = useCallback(() => dispatch({ type: "dismiss_notice" }), []);
  const dismissDemoOffer = useCallback(() => dispatch({ type: "dismiss_demo_offer" }), []);
  const dismissPartnerLeft = useCallback(() => dispatch({ type: "dismiss_partner_left" }), []);
  const clearError = useCallback(() => dispatch({ type: "error", message: null }), []);

  const logout = useCallback(async () => {
    await post({ type: "leave" });
    try {
      sessionStorage.removeItem(KEY_TOKEN);
      sessionStorage.removeItem(KEY_YOU);
    } catch { /* ignore */ }
    dispatch({ type: "logout" });
  }, [post]);

  return useMemo(
    () => ({
      state,
      restored,
      startGuest,
      findChat,
      cancelQueue,
      demo,
      pledge,
      setNote,
      inviteUser,
      respondInvite,
      cancelInvite,
      reconnect,
      transport,
      skip,
      endChat,
      blockPartner,
      send,
      pingTyping,
      dismissNotice,
      dismissDemoOffer,
      dismissPartnerLeft,
      clearError,
      logout,
    }),
    [
      state, restored, startGuest, findChat, cancelQueue, demo, pledge, setNote, inviteUser, respondInvite,
      cancelInvite, reconnect, transport, skip, endChat, blockPartner, send, pingTyping,
      dismissNotice, dismissDemoOffer, dismissPartnerLeft, clearError, logout,
    ],
  );
}

/** Pre-authentication presence polling. */
export function usePresence(active: boolean) {
  const ref = useRef<Counts>({ online: 0, searching: 0, chatting: 0 });
  const [, force] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/presence", { cache: "no-store" });
        const j = (await res.json()) as Counts;
        if (alive && (j.online !== ref.current.online || j.searching !== ref.current.searching || j.chatting !== ref.current.chatting)) {
          ref.current = j;
          force();
        }
      } catch { /* ignore */ }
    };
    void tick();
    const id = setInterval(tick, 6000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [active]);

  return ref.current;
}
