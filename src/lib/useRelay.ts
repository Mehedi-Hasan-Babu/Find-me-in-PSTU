"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

export type Phase = "auth" | "lobby" | "queue" | "chat";
export type FilterMode = "any" | "faculty" | "session";

export interface You {
  alias: string;
  anonId: string;
  faculty: string;
  session: string;
  programme?: string | null;
  facultyAbbr?: string;
  facultyName?: string;
  sessionLabel?: string;
  programmeLabel?: string | null;
}

export interface Partner {
  alias: string;
  anonId: string;
  shared?: boolean;
  isDemo?: boolean;
  faculty?: string;
  session?: string;
  programme?: string;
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
  filter: FilterMode;
  share: boolean;
  queueSince: number | null;
  notice: Notice | null;
  error: string | null;
  connected: boolean;
  roomId: string | null;
}

const EMPTY: State = {
  phase: "auth",
  token: null,
  you: null,
  partner: null,
  messages: [],
  typing: false,
  counts: { online: 0, searching: 0, chatting: 0 },
  filter: "any",
  share: false,
  queueSince: null,
  notice: null,
  error: null,
  // Optimistic: the buttons must not be greyed out during the first handshake.
  connected: true,
  roomId: null,
};

type Action =
  | { type: "restore"; token: string; you: You }
  | { type: "auth"; token: string; you: You }
  | { type: "hello"; you: You; counts: Counts; partner?: Partner; messages?: Msg[]; roomId?: string; queueSince?: number | null }
  | { type: "presence"; counts: Counts }
  | { type: "queue_joined"; since: number; filter: FilterMode }
  | { type: "queue_cancelled" }
  | { type: "matched"; partner: Partner; roomId: string; you: You | null }
  | { type: "system"; text: string }
  | { type: "msg"; msg: Msg }
  | { type: "delivered"; ids: string[] }
  | { type: "read" }
  | { type: "typing"; on: boolean }
  | { type: "partner_left"; text: string }
  | { type: "chat_ended" }
  | { type: "state"; state: Phase }
  | { type: "notice"; title: string; body: string }
  | { type: "dismiss_notice" }
  | { type: "error"; message: string | null }
  | { type: "filter"; filter: FilterMode }
  | { type: "share"; share: boolean }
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
      // The server's `you` payload is compact; keep the display labels we
      // already resolved on the auth exchange.
      const merged: You = state.you ? { ...state.you, ...action.you } : action.you;
      const next: State = {
        ...state,
        you: merged,
        filter: (action.you as You & { filter?: FilterMode }).filter ?? state.filter,
        share: (action.you as You & { share?: boolean }).share ?? state.share,
        counts: action.counts,
        partner: action.partner ?? null,
        messages: action.messages ?? [],
        roomId: action.roomId ?? null,
        connected: true,
        error: null,
      };
      if (action.partner) next.phase = "chat";
      else if (action.queueSince) {
        next.phase = "queue";
        next.queueSince = action.queueSince;
      } else next.phase = "lobby";
      return next;
    }
    case "presence":
      return { ...state, counts: action.counts };
    case "queue_joined":
      return { ...state, phase: "queue", queueSince: action.since, filter: action.filter, error: null };
    case "queue_cancelled":
      return { ...state, phase: "lobby", queueSince: null };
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
        phase: "lobby",
        partner: null,
        roomId: null,
        typing: false,
        messages: [],
        notice: { title: "Partner disconnected", body: action.text },
      };
    case "chat_ended":
      return {
        ...state,
        phase: "lobby",
        partner: null,
        roomId: null,
        typing: false,
        messages: [],
      };
    case "state":
      return { ...state, phase: action.state, queueSince: action.state === "queue" ? state.queueSince : null };
    case "notice":
      return { ...state, notice: { title: action.title, body: action.body } };
    case "dismiss_notice":
      return { ...state, notice: null };
    case "error":
      return { ...state, error: action.message };
    case "filter":
      return { ...state, filter: action.filter };
    case "share":
      return { ...state, share: action.share };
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
  const tokenRef = useRef<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const typingClear = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingPost = useRef(0);
  const readPending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterRef = useRef<FilterMode>("any");
  const [streamNonce, setStreamNonce] = useState(0);
  const reconnect = useCallback(() => setStreamNonce((n) => n + 1), []);
  /** Which uplink is carrying events: native SSE, or the long-poll fallback. */
  const [transport, setTransport] = useState<"sse" | "poll">("sse");
  const countsRef = useRef<Counts>({ online: 0, searching: 0, chatting: 0 });

  useEffect(() => {
    filterRef.current = state.filter;
  }, [state.filter]);

  useEffect(() => {
    countsRef.current = state.counts;
  }, [state.counts]);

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
          dispatch({ type: "notice", title: "Session expired", body: String(data.error ?? "Please authenticate again.") });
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
          });
          break;
        case "presence":
          dispatch({ type: "presence", counts: evt as unknown as Counts });
          break;
        case "queue_joined":
          dispatch({
            type: "queue_joined",
            since: (evt.since as number) ?? Date.now(),
            filter: (evt.filter as FilterMode) ?? "any",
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
          // Omegle-style: fall straight back into the line so waits stay near zero.
          const f = filterRef.current;
          window.setTimeout(() => {
            if (tokenRef.current) void post({ type: "queue", filter: f });
          }, 550);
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
        case "filter_set":
          dispatch({ type: "filter", filter: evt.filter as FilterMode });
          break;
        case "share_set":
          dispatch({ type: "share", share: Boolean(evt.share) });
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
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

    void (async () => {
      while (alive) {
        if (delay) await sleep(delay);
        if (!alive) return;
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
              title: "Session expired",
              body: "Please authenticate again.",
            });
            return;
          }
          if (!res.ok) throw new Error(`poll ${res.status}`);
          const data = (await res.json()) as { events?: Record<string, unknown>[] };
          if (!alive) return;
          delay = 0;
          first = false;
          dispatch({ type: "connected", on: true });
          for (const evt of data.events ?? []) handleEvent(evt);
        } catch {
          if (!alive) return;
          dispatch({ type: "connected", on: false });
          delay = 3000;
        }
      }
    })();

    return () => {
      alive = false;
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
  }, []);

  /* ── actions ────────────────────────────────────────────────────────── */
  const authenticate = useCallback(
    async (input: { roll: string; faculty: string; programme?: string | null }) => {
      const data = await (async () => {
        try {
          const res = await fetch("/api/relay", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "auth", ...input }),
            cache: "no-store",
          });
          const j = (await res.json()) as Record<string, unknown>;
          if (!res.ok) throw Object.assign(new Error(String(j.error ?? "Verification failed.")), { field: j.field });
          return j;
        } catch (e) {
          throw e;
        }
      })();

      const token = String(data.token);
      const you = data.you as You;
      try {
        sessionStorage.setItem(KEY_TOKEN, token);
        sessionStorage.setItem(KEY_YOU, JSON.stringify(you));
      } catch { /* ignore */ }
      dispatch({ type: "auth", token, you });
      return { token, you, warning: (data.warning as string | null) ?? null };
    },
    [],
  );

  const findChat = useCallback(() => post({ type: "queue", filter: state.filter }), [post, state.filter]);
  const cancelQueue = useCallback(() => post({ type: "cancel_queue" }), [post]);
  const demo = useCallback(() => post({ type: "demo" }), [post]);
  const skip = useCallback(() => post({ type: "next" }), [post]);
  const endChat = useCallback(() => post({ type: "end" }), [post]);
  const blockPartner = useCallback(() => post({ type: "block" }), [post]);

  const setFilter = useCallback(
    (filter: FilterMode) => {
      dispatch({ type: "filter", filter });
      post({ type: "filter", filter });
    },
    [post],
  );

  const setShare = useCallback(
    (share: boolean) => {
      dispatch({ type: "share", share });
      post({ type: "share", share });
    },
    [post],
  );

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
      authenticate,
      findChat,
      cancelQueue,
      demo,
      reconnect,
      transport,
      skip,
      endChat,
      blockPartner,
      setFilter,
      setShare,
      send,
      pingTyping,
      dismissNotice,
      clearError,
      logout,
    }),
    [
      state, authenticate, findChat, cancelQueue, demo, reconnect, transport, skip, endChat,
      blockPartner, setFilter, setShare, send, pingTyping, dismissNotice, clearError, logout,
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
