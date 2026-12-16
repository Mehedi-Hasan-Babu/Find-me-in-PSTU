"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Bot,
  Check,
  CheckCheck,
  ExternalLink,
  Flag,
  Lock,
  LogOut,
  MessageSquarePlus,
  Send,
  SkipForward,
  Smile,
  X,
} from "lucide-react";
import { Header } from "@/components/Header";
import { Wordmark } from "@/components/Wordmark";
import { useRelay, type FilterMode, type Msg } from "@/lib/useRelay";

type Relay = ReturnType<typeof useRelay>;

const FILTERS: { key: FilterMode; label: string }[] = [
  { key: "any", label: "Anyone" },
  { key: "faculty", label: "Same faculty" },
  { key: "session", label: "Same session" },
];

const REASONS = [
  "Harassment or abuse",
  "Explicit content",
  "Spam or advertising",
  "Sharing identities",
  "Something else",
];

const OPENERS = [
  "hi, which faculty are you?",
  "how's the semester going?",
  "what batch are you in?",
  "ok this is fun",
];

const URL_RE = /(https?:\/\/[^\s<>"']+)/gi;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const MAX = 500;

const clock = (ts: number) =>
  `${String(new Date(ts).getHours()).padStart(2, "0")}:${String(
    new Date(ts).getMinutes(),
  ).padStart(2, "0")}`;

const initial = (name: string) => (name || "?").trim().charAt(0).toUpperCase();

function Body({ text }: { text: string }) {
  const parts = text.replace(CONTROL_RE, "").split(URL_RE);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={p}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="break-all underline underline-offset-2"
            style={{ color: "var(--c-tick)" }}
          >
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

function Ticks({ state }: { state?: Msg["state"] }) {
  if (!state) return null;
  const color = state === "read" ? "var(--c-tick)" : "color-mix(in srgb, var(--c-ink) 45%, transparent)";
  if (state === "sent") return <Check size={13} strokeWidth={2.4} style={{ color }} />;
  return <CheckCheck size={13} strokeWidth={2.4} style={{ color }} />;
}

/* ── message row ──────────────────────────────────────────────────────── */

function Row({ m }: { m: Msg }) {
  if (m.kind === "sys") {
    return (
      <div className="my-2 flex justify-center">
        <span className="rounded-lg bg-card/90 px-3 py-1.5 text-center text-[12.5px] text-muted shadow-sm">
          {m.text}
        </span>
      </div>
    );
  }
  return (
    <div className={`flex ${m.mine ? "justify-end" : "justify-start"}`}>
      <div className={`bubble ${m.mine ? "bubble-out" : "bubble-in"}`}>
        <Body text={m.text} />
        <span className="bubble-meta">
          {clock(m.ts)}
          {m.mine && <Ticks state={m.state ?? "sent"} />}
        </span>
      </div>
    </div>
  );
}

/* ── right pane: the conversation ─────────────────────────────────────── */

function Conversation({ relay }: { relay: Relay }) {
  const { state, send, skip, endChat, report, pingTyping, clearError } = relay;
  const [value, setValue] = useState("");
  const [reportOpen, setReportOpen] = useState(false);
  const [reason, setReason] = useState(REASONS[0]);
  const [atBottom, setAtBottom] = useState(true);
  const [unread, setUnread] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef(true);

  const scrollEnd = useCallback((smooth = true) => {
    const el = listRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  useLayoutEffect(() => {
    bottomRef.current = true;
    setAtBottom(true);
    setUnread(0);
    requestAnimationFrame(() => scrollEnd(false));
  }, [state.roomId, scrollEnd]);

  useEffect(() => {
    if (bottomRef.current) requestAnimationFrame(() => scrollEnd(true));
    else setUnread((n) => n + 1);
  }, [state.messages.length, scrollEnd]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    bottomRef.current = bottom;
    setAtBottom(bottom);
    if (bottom) setUnread(0);
  };

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (reportOpen) setReportOpen(false);
      else skip();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reportOpen, skip]);

  const submit = () => {
    const text = value.slice(0, MAX);
    if (!text.trim()) return;
    send(text);
    setValue("");
    bottomRef.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => scrollEnd(true));
  };

  const chars = value.length;
  const over = chars > MAX;
  const partner = state.partner;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* header */}
      <div className="flex flex-none items-center gap-3 border-b border-line bg-card px-3 py-2 sm:px-4">
        <span className="avatar h-10 w-10 text-[15px]">{initial(partner?.alias ?? "?")}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-[15.5px] font-semibold tracking-[-0.01em]">
            {partner?.alias ?? "Partner"}
          </p>
          <p className="truncate text-[12.5px]" style={{ color: state.typing ? "var(--c-accent)" : "var(--c-muted)" }}>
            {state.typing ? "typing…" : "online · anonymous"}
          </p>
        </div>
        <button
          onClick={skip}
          className="btn btn-ghost px-3 py-2 text-[13px]"
          title="Next partner (Esc)"
        >
          <SkipForward size={14} strokeWidth={2.4} /> Next
        </button>
        <button onClick={endChat} className="iconbtn" title="End chat" aria-label="End chat">
          <LogOut size={17} strokeWidth={1.9} />
        </button>
        <button
          onClick={() => setReportOpen((v) => !v)}
          className={`iconbtn ${reportOpen ? "text-bad" : ""}`}
          title="Report partner"
          aria-label="Report partner"
        >
          <Flag size={16} strokeWidth={1.9} />
        </button>
      </div>

      {/* report */}
      {reportOpen && (
        <div className="flex flex-none flex-wrap items-end gap-3 border-b border-line bg-raised px-4 py-3">
          <div className="min-w-[12rem] flex-1">
            <p className="label">Report &amp; block — identities stay hidden</p>
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="input mt-2 py-2 text-[13.5px]"
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <button
            onClick={() => {
              report(reason);
              setReportOpen(false);
            }}
            className="btn btn-ghost border-bad text-bad"
          >
            File report
          </button>
          <button onClick={() => setReportOpen(false)} className="iconbtn" aria-label="Cancel">
            <X size={16} />
          </button>
        </div>
      )}

      {/* messages */}
      <div className="relative min-h-0 flex-1 wallpaper">
        <div
          ref={listRef}
          onScroll={onScroll}
          className="scroll-thin h-full overflow-y-auto px-3 py-4 sm:px-8"
        >
          <div className="mx-auto flex max-w-[52rem] flex-col gap-2">
            <div className="mb-1 flex justify-center">
              <span className="rounded-lg bg-card/90 px-3 py-1.5 text-[12px] text-muted shadow-sm">
                Messages are not stored — this room disappears when you leave.
              </span>
            </div>
            {state.messages.map((m) => (
              <Row key={m.id} m={m} />
            ))}
            {state.typing && (
              <div className="flex justify-start">
                <div className="bubble bubble-in flex items-center gap-1.5 py-3">
                  <span className="typing-dot h-1.5 w-1.5 rounded-full" style={{ background: "var(--c-muted)" }} />
                  <span className="typing-dot h-1.5 w-1.5 rounded-full" style={{ background: "var(--c-muted)" }} />
                  <span className="typing-dot h-1.5 w-1.5 rounded-full" style={{ background: "var(--c-muted)" }} />
                </div>
              </div>
            )}
            <div className="h-1" />
          </div>
        </div>

        {!atBottom && (
          <button
            onClick={() => {
              bottomRef.current = true;
              setAtBottom(true);
              setUnread(0);
              scrollEnd(true);
            }}
            className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-card px-3.5 py-2 text-[12.5px] font-medium text-muted shadow-md hover:text-ink"
          >
            <ArrowDown size={14} strokeWidth={2.2} />
            Latest{unread > 0 ? ` · ${unread}` : ""}
          </button>
        )}
      </div>

      {/* composer */}
      <div className="flex-none bg-card px-2.5 py-2.5 sm:px-4">
        {!state.messages.some((m) => m.kind === "msg" && m.mine) && (
          <div className="mx-auto mb-2 flex max-w-[52rem] flex-wrap gap-2">
            {OPENERS.map((o) => (
              <button
                key={o}
                onClick={() => send(o)}
                className="rounded-full border border-line bg-raised px-3 py-1.5 text-[12.5px] text-muted transition-colors hover:border-accent hover:text-ink"
              >
                {o}
              </button>
            ))}
          </div>
        )}

        <div className="mx-auto flex max-w-[52rem] items-end gap-2">
          <span className="iconbtn mb-1 flex-none" aria-hidden>
            <Smile size={20} strokeWidth={1.8} />
          </span>
          <textarea
            ref={inputRef}
            rows={1}
            value={value}
            onChange={(e) => {
              const next = e.target.value.slice(0, MAX + 40);
              setValue(next);
              if (next.length <= MAX) pingTyping();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="Type a message"
            className="scroll-thin max-h-[120px] min-h-[44px] flex-1 resize-none rounded-3xl border border-line bg-raised px-4 py-3 text-[15px] leading-snug text-ink placeholder:text-faint focus:border-accent focus:bg-card focus:outline-none"
          />
          <button
            onClick={submit}
            disabled={!value.trim() || over}
            aria-label="Send message"
            className="mb-0.5 grid h-11 w-11 flex-none place-items-center rounded-full bg-accent text-onaccent transition-transform hover:scale-105 active:scale-95 disabled:opacity-40"
          >
            <Send size={18} strokeWidth={2.1} />
          </button>
        </div>

        <div className="mx-auto mt-1.5 flex max-w-[52rem] justify-between px-12 text-[11.5px] text-faint">
          <span>
            {state.error ? (
              <button onClick={clearError} className="text-bad">
                {state.error}
              </button>
            ) : (
              "Enter to send · Esc for next"
            )}
          </span>
          <span className={`num ${over ? "text-bad" : ""}`}>
            {chars}/{MAX}
          </span>
        </div>
      </div>
    </div>
  );
}

/* ── right pane: nothing selected ─────────────────────────────────────── */

function Splash() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center border-b-[6px] border-accent bg-card px-8 text-center">
      <img src="/logo.svg" alt="Find me in PSTU" className="h-14 w-14 flex-none" />
      <span className="mt-5 grid h-24 w-24 place-items-center overflow-hidden rounded-full border border-line bg-white">
        <img
          src="images/pstu-logo.png"
          alt="Patuakhali Science and Technology University"
          className="h-20 w-20 object-contain"
        />
      </span>
      <h2 className="mt-5 text-[28px] leading-tight">
        <Wordmark />
      </h2>
      <p className="mt-2.5 max-w-sm text-[15px] leading-relaxed text-muted">
        Pick <strong className="font-semibold text-ink">Find a chat</strong> on the left to be
        paired with a verified PSTU student.
      </p>
      <p className="mt-7 flex items-center gap-2 text-[13px] text-faint">
        <Lock size={14} strokeWidth={1.8} />
        No names · no profiles · nothing saved
      </p>
    </div>
  );
}

/* ── left pane: the chat list ─────────────────────────────────────────── */

function ChatList({ relay, inChat }: { relay: Relay; inChat: boolean }) {
  const { state, findChat, cancelQueue, demo, reconnect, transport, setFilter } = relay;
  const searching = state.phase === "queue";
  const alone = state.counts.online <= 1;

  const openSecondWindow = () => {
    const f = state.you?.faculty ?? "02";
    const s = state.you?.session ?? "20";
    const partner = f === "10" ? "01" : String(Number(f) + 1).padStart(2, "0");
    window.open(`/verify?faculty=${partner}&roll=${s}${partner}007&auto=1`, "_blank", "noopener");
  };

  const lastMsg = [...state.messages].reverse().find((m) => m.kind === "msg");
  const link = !state.connected
    ? "reconnecting…"
    : transport === "poll"
      ? "polling"
      : "live";

  return (
    <>
      {/* pane header */}
      <div className="flex flex-none items-center justify-between border-b border-line px-4 py-3">
        <h1 className="font-display text-[17px] font-semibold tracking-[-0.01em]">Chats</h1>
        <span
          className="flex items-center gap-1.5 text-[12px] font-medium"
          style={{ color: state.connected ? "var(--c-muted)" : "var(--c-bad)" }}
        >
          <span
            className={`dot ${state.connected ? "dot-live" : ""}`}
            style={state.connected ? undefined : { background: "var(--c-bad)" }}
          />
          {link}
        </span>
      </div>

      {!state.connected && (
        <div className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-xl border border-bad/40 bg-bad/5 px-3 py-2.5">
          <span className="text-[13px] text-bad">Not connected to the relay.</span>
          <button onClick={reconnect} className="btn btn-ghost px-3 py-1.5 text-[13px]">
            Reconnect
          </button>
        </div>
      )}

      {/* actions */}
      <div className="flex-none px-3 pt-3">
        <div className="rounded-2xl border border-line bg-card p-3">
          <button
            onClick={findChat}
            disabled={!state.connected || searching}
            className="btn btn-primary w-full"
          >
            <MessageSquarePlus size={16} strokeWidth={2.1} />
            {searching ? "Searching…" : "Find a chat"}
          </button>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              onClick={demo}
              disabled={!state.connected || searching}
              className="btn btn-ghost flex-1 px-3 py-2 text-[13px]"
            >
              <Bot size={15} strokeWidth={2} /> Practice demo
            </button>
            <button
              onClick={openSecondWindow}
              className="btn btn-ghost flex-1 px-3 py-2 text-[13px]"
            >
              <ExternalLink size={14} strokeWidth={2} /> 2nd window
            </button>
          </div>
          <div className="mt-3 flex rounded-full bg-raised p-1">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={`flex-1 rounded-full px-2 py-1.5 text-[12.5px] font-medium transition-colors ${
                  state.filter === f.key ? "bg-accent text-onaccent" : "text-muted hover:text-ink"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* list */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {searching && (
          <div className="wrow wrow-active">
            <span className="avatar h-[52px] w-[52px]">
              <span
                className="spinner h-6 w-6"
                style={{ borderColor: "rgba(255,255,255,.35)", borderTopColor: "#ffffff" }}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15.5px] font-medium">
                Searching for a student…
              </span>
              <span className="block truncate text-[13.5px] text-muted">
                {alone ? "You're alone — a demo partner joins in a moment" : "Waiting in the line…"}
              </span>
            </span>
            <button
              onClick={cancelQueue}
              className="flex-none rounded-full border border-line px-3 py-1.5 text-[12.5px] font-medium text-muted hover:text-ink"
            >
              Cancel
            </button>
          </div>
        )}

        {inChat && state.partner && (
          <div className="wrow wrow-active">
            <span className="avatar h-[52px] w-[52px] text-[17px]">
              {initial(state.partner.alias)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[15.5px] font-medium">
                  {state.partner.alias}
                </span>
                <span className="num flex-none text-[11.5px] text-faint">
                  {lastMsg ? clock(lastMsg.ts) : clock(Date.now())}
                </span>
              </span>
              <span className="mt-0.5 flex items-center gap-1 text-[13.5px] text-muted">
                <span className="truncate">
                  {state.typing
                    ? "typing…"
                    : (lastMsg?.text ?? "Say hello — nothing is saved")}
                </span>
              </span>
            </span>
          </div>
        )}

        {!searching && !inChat && (
          <>
            <button className="wrow w-full text-left" onClick={findChat}>
              <span className="avatar h-[52px] w-[52px] text-onaccent" style={{ background: "var(--c-accent)" }}>
                <MessageSquarePlus size={22} strokeWidth={2} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15.5px] font-medium">New chat</span>
                <span className="block truncate text-[13.5px] text-muted">
                  Pair with a verified PSTU student
                </span>
              </span>
            </button>
            <button className="wrow w-full text-left" onClick={demo}>
              <span className="avatar h-[52px] w-[52px] text-[19px]">
                <Bot size={22} strokeWidth={1.9} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15.5px] font-medium">Demo partner</span>
                <span className="block truncate text-[13.5px] text-muted">
                  Practice the chat on your own
                </span>
              </span>
            </button>
          </>
        )}

        <div className="px-4 py-5 text-[12.5px] leading-relaxed text-faint">
          {state.counts.searching > 0 && (
            <p className="mb-1.5">
              <span className="num text-muted">{state.counts.searching}</span> waiting ·{" "}
              <span className="num text-muted">{state.counts.chatting}</span> in chat
            </p>
          )}
          Matching needs two people — if nobody is online you are dropped into a demo partner
          after a few seconds instead of waiting forever.
        </div>
      </div>

      {/* own profile */}
      <div className="flex flex-none items-center gap-3 border-t border-line bg-card px-3 py-2.5">
        <span className="avatar h-9 w-9 text-[14px]">{initial(state.you?.alias ?? "?")}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium">
            {state.you?.alias ?? "—"}
          </span>
          <span className="block truncate text-[12px] text-faint">
            Session {state.you?.session ?? "—"} · {state.you?.faculty ?? "—"}
          </span>
        </span>
        <span className="dot" title="online" />
      </div>
    </>
  );
}

/* ── page ─────────────────────────────────────────────────────────────── */

export default function ChatPage() {
  const relay = useRelay();
  const { state } = relay;
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (ready && !state.token) router.replace("/auth");
  }, [ready, state.token, router]);

  const inChat = state.phase === "chat";

  if (!ready || !state.token) {
    return (
      <>
        <Header online={0} />
        <main className="flex items-center justify-center px-4 py-24">
          <div className="spinner" />
        </main>
      </>
    );
  }

  return (
    <>
      <Header online={state.counts.online} />

      <main className="mx-auto flex h-[calc(100dvh-3.5rem)] max-w-[1400px] overflow-hidden">
        <aside
          className={`min-h-0 w-full flex-col border-r border-line bg-card lg:flex lg:w-[24rem] xl:w-[26rem] ${
            inChat ? "hidden" : "flex"
          }`}
        >
          <ChatList relay={relay} inChat={inChat} />
        </aside>

        <section
          className={`min-h-0 min-w-0 flex-1 flex-col ${inChat ? "flex" : "hidden lg:flex"}`}
        >
          {inChat ? <Conversation relay={relay} /> : <Splash />}
        </section>
      </main>

      {state.notice && (
        <div
          className="fixed inset-0 z-50 grid place-items-center px-5"
          style={{ background: "color-mix(in srgb, var(--c-ink) 35%, transparent)" }}
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-card p-6 shadow-2xl">
            <p className="label">Notice</p>
            <h2 className="font-display mt-3 text-[19px] font-semibold tracking-tight">
              {state.notice.title}
            </h2>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">{state.notice.body}</p>
            <button onClick={relay.dismissNotice} className="btn btn-primary mt-6 w-full">
              Continue
            </button>
          </div>
        </div>
      )}
    </>
  );
}
