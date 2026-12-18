"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  Bot,
  Check,
  CheckCheck,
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
import { useRelay, type Msg } from "@/lib/useRelay";
import {
  containsProfanity,
  MESSAGE_MODERATION_WARNING,
  NOTE_MODERATION_WARNING,
} from "@/lib/profanityFilter";

type Relay = ReturnType<typeof useRelay>;

type StartAction =
  | { type: "queue" }
  | { type: "skip" }
  | { type: "demo" }
  | { type: "invite"; targetId: string }
  | { type: "accept-invite"; inviteId: string };

const PLEDGE_KEY = "pstu.respect-pledge";

const OPENERS = [
  "hi, what brings you here?",
  "how's the semester going?",
  "what are you studying?",
  "ok this is fun",
];

const DEMO_OPENERS = [
  "How do I find a chat?",
  "Is my chat saved?",
  "Can I just talk?",
];

const URL_RE = /(https?:\/\/[^\s<>"']+)/gi;
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const MAX = 500;

function shouldHideLocalRedisConfigurationError(message: string | null): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    Boolean(
      message?.includes("UPSTASH_REDIS_REST_URL") &&
        message.includes("KV_REST_API_URL"),
    )
  );
}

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

function Conversation({ relay, onSkip }: { relay: Relay; onSkip: () => void }) {
  const { state, send, endChat, blockPartner, pingTyping, clearError } = relay;
  const [value, setValue] = useState("");
  const [blockOpen, setBlockOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [unread, setUnread] = useState(0);
  const [confirmSkip, setConfirmSkip] = useState(false);
  const [moderationWarning, setModerationWarning] = useState<string | null>(null);

  const partner = state.partner;

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const skipButtonRef = useRef<HTMLButtonElement>(null);
  const skipTimerRef = useRef<number | null>(null);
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

  const resetSkipConfirmation = useCallback(() => {
    if (skipTimerRef.current !== null) window.clearTimeout(skipTimerRef.current);
    skipTimerRef.current = null;
    setConfirmSkip(false);
  }, []);

  const handleSkip = useCallback(() => {
    if (confirmSkip) {
      resetSkipConfirmation();
      onSkip();
      return;
    }

    setConfirmSkip(true);
    skipTimerRef.current = window.setTimeout(() => {
      skipTimerRef.current = null;
      setConfirmSkip(false);
    }, 3500);
  }, [confirmSkip, onSkip, resetSkipConfirmation]);

  useEffect(() => {
    const isSkipButton = (target: EventTarget | null) =>
      target instanceof Node && Boolean(skipButtonRef.current?.contains(target));
    const onPointerDown = (event: PointerEvent) => {
      if (!isSkipButton(event.target)) resetSkipConfirmation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (blockOpen) setBlockOpen(false);
        else handleSkip();
      } else if (!isSkipButton(event.target)) {
        resetSkipConfirmation();
      }
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [blockOpen, handleSkip, resetSkipConfirmation]);

  useEffect(
    () => () => {
      if (skipTimerRef.current !== null) window.clearTimeout(skipTimerRef.current);
    },
    [],
  );

  const sendMessage = (text: string): boolean => {
    if (containsProfanity(text)) {
      setModerationWarning(MESSAGE_MODERATION_WARNING);
      return false;
    }
    setModerationWarning(null);
    send(text);
    return true;
  };

  const submit = () => {
    const text = value.slice(0, MAX);
    if (!text.trim()) return;
    if (!sendMessage(text)) return;
    setValue("");
    bottomRef.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => scrollEnd(true));
  };

  const chars = value.length;
  const over = chars > MAX;
  const openers = partner?.isDemo ? DEMO_OPENERS : OPENERS;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* header */}
      <div className="flex flex-none items-center gap-3 border-b border-line bg-card px-3 py-2 sm:px-4">
        <span className="avatar h-10 w-10 text-[15px]">{initial(partner?.alias ?? "?")}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-[15.5px] font-semibold tracking-[-0.01em]">
            {partner?.alias ?? "Partner"}
          </p>
          <p className="truncate text-[12.5px]" style={{ color: state.typing ? "var(--c-accent)" : "var(--c-muted)" }}>
            {state.typing
              ? "typing…"
              : state.partnerLeft
                ? "left the chat"
              : partner?.isDemo
                ? "Demo partner · saved replies"
                : "online · anonymous"}
          </p>
        </div>
        {!state.partnerLeft && (
          <>
            <button
              ref={skipButtonRef}
              onClick={handleSkip}
              className={`btn px-3 py-2 text-[13px] ${
                confirmSkip ? "border border-warn bg-warn/10 text-warn" : "btn-ghost"
              }`}
              title={confirmSkip ? "Click again to skip" : "Skip partner (Esc)"}
              aria-label={confirmSkip ? "Confirm skip" : "Skip"}
            >
              <SkipForward size={14} strokeWidth={2.4} /> {confirmSkip ? "Sure?" : "Skip"}
            </button>
            <button onClick={endChat} className="iconbtn" title="End chat" aria-label="End chat">
              <LogOut size={17} strokeWidth={1.9} />
            </button>
            <button
              onClick={() => setBlockOpen((v) => !v)}
              className={`iconbtn ${blockOpen ? "text-bad" : ""}`}
              title="Block partner"
              aria-label="Block partner"
            >
              <Flag size={16} strokeWidth={1.9} />
            </button>
          </>
        )}
      </div>

      {/* block */}
      {blockOpen && !state.partnerLeft && (
        <div className="flex flex-none flex-wrap items-end gap-3 border-b border-line bg-raised px-4 py-3">
          <div className="min-w-[12rem] flex-1">
            <p className="label">Block this partner</p>
            <p className="mt-1 text-[12px] text-muted">
              This ends the chat and prevents another match during this session.
            </p>
          </div>
          <button
            onClick={() => {
              blockPartner();
              setBlockOpen(false);
            }}
            className="btn btn-ghost border-bad text-bad"
          >
            Block and leave
          </button>
          <button onClick={() => setBlockOpen(false)} className="iconbtn" aria-label="Cancel">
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
                {partner?.isDemo
                  ? "Demo replies use saved keyword patterns; messages disappear when this room ends."
                  : "Messages are not stored — this room disappears when you leave."}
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
      {state.partnerLeft ? (
        <div className="flex-none bg-card px-4 py-4 text-center text-[13px] text-muted">
          This conversation remains visible until you choose Home or Next Chat.
        </div>
      ) : (
      <div className="flex-none bg-card px-2.5 py-2.5 sm:px-4">
        {!state.messages.some((m) => m.kind === "msg" && m.mine) && (
          <div className="mx-auto mb-2 flex max-w-[52rem] flex-wrap gap-2">
            {openers.map((o) => (
              <button
                key={o}
                onClick={() => sendMessage(o)}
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
              setModerationWarning(null);
              if (next.length <= MAX) pingTyping();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="Type a message"
            className="scroll-thin max-h-[120px] min-h-[44px] flex-1 resize-none rounded-3xl border border-line bg-raised px-4 py-3 text-base leading-snug text-ink placeholder:text-faint focus:border-accent focus:bg-card focus:outline-none"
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

        {moderationWarning && (
          <p role="alert" className="mx-auto mt-2 max-w-[52rem] px-12 text-[12px] text-bad">
            {moderationWarning}
          </p>
        )}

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
      )}

    </div>
  );
}

/* ── right pane: nothing selected ─────────────────────────────────────── */

function Splash() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center border-b-[6px] border-accent bg-card px-8 text-center">
      <img src="/logo.png" alt="Find me in PSTU" className="h-14 w-14 flex-none" />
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
        paired with another anonymous participant.
      </p>
      <p className="mt-7 flex items-center gap-2 text-[13px] text-faint">
        <Lock size={14} strokeWidth={1.8} />
        No names · no profiles · nothing saved
      </p>
    </div>
  );
}

/* ── left pane: the chat list ─────────────────────────────────────────── */

function ChatList({
  relay,
  inChat,
  onStart,
}: {
  relay: Relay;
  inChat: boolean;
  onStart: (action: StartAction) => void;
}) {
  const {
    state,
    cancelQueue,
    setNote,
    cancelInvite,
    clearError,
    reconnect,
    transport,
  } = relay;
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteWarning, setNoteWarning] = useState<string | null>(null);
  const searching = state.phase === "queue";
  const alone = state.counts.online <= 1;
  const publicNote = noteDraft ?? state.note;
  const noteSharers = state.directory.filter((person) => person.note.trim().length > 0);

  const lastMsg = [...state.messages].reverse().find((m) => m.kind === "msg");
  const link = !state.connected
    ? "reconnecting…"
    : transport === "poll"
      ? "polling"
      : "live";

  const saveNote = async (note: string) => {
    if (containsProfanity(note)) {
      setNoteWarning(NOTE_MODERATION_WARNING);
      return;
    }

    setNoteWarning(null);
    setNoteSaving(true);
    try {
      const result = await setNote(note);
      if (result) setNoteDraft(null);
    } finally {
      setNoteSaving(false);
    }
  };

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
            onClick={() => onStart({ type: "queue" })}
            disabled={!state.connected || searching}
            className="btn btn-primary w-full"
          >
            <MessageSquarePlus size={16} strokeWidth={2.1} />
            {searching ? "Searching…" : "Find a chat"}
          </button>
        </div>
      </div>

      <form
        className="mx-3 mt-3 rounded-2xl border border-line bg-card p-3"
        onSubmit={(event) => {
          event.preventDefault();
          void saveNote(publicNote);
        }}
      >
        <label htmlFor="public-note" className="label">Share a note</label>
        <textarea
          id="public-note"
          value={publicNote}
          maxLength={160}
          onChange={(event) => {
            setNoteDraft(event.target.value);
            setNoteWarning(null);
          }}
          placeholder="What would you like to talk about?"
          className="mt-2 min-h-16 w-full resize-y rounded-xl border border-line bg-raised px-3 py-2 text-[13px] text-ink placeholder:text-faint focus:border-accent focus:outline-none"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[11px] text-faint">Visible to everyone online · 160 characters</span>
          <button
            type="submit"
            disabled={noteSaving || publicNote.trim() === state.note}
            className="btn btn-ghost px-3 py-1.5 text-[12px]"
          >
            {noteSaving ? "Sharing…" : state.note ? "Update" : "Share"}
          </button>
        </div>
        {noteWarning && (
          <p role="alert" className="mt-2 text-[12px] leading-relaxed text-bad">
            {noteWarning}
          </p>
        )}
        {state.note && (
          <button
            type="button"
            disabled={noteSaving}
            onClick={() => void saveNote("")}
            className="mt-1 text-[11px] text-muted underline underline-offset-2 hover:text-ink disabled:opacity-50"
          >
            Clear note
          </button>
        )}
      </form>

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
                Searching for a chat…
              </span>
              <span className="block truncate text-[13.5px] text-muted">
                {alone ? "You're alone — we'll keep looking" : "Waiting in the line…"}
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
            <button className="wrow w-full text-left" onClick={() => onStart({ type: "queue" })}>
              <span className="avatar h-[52px] w-[52px] text-onaccent" style={{ background: "var(--c-accent)" }}>
                <MessageSquarePlus size={22} strokeWidth={2} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15.5px] font-medium">New chat</span>
                <span className="block truncate text-[13.5px] text-muted">
                  Pair with someone anonymously
                </span>
              </span>
            </button>
            <button className="wrow w-full text-left" onClick={() => onStart({ type: "demo" })}>
              <span className="avatar h-[52px] w-[52px] text-[19px]">
                <Bot size={22} strokeWidth={1.9} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15.5px] font-medium">Demo partner</span>
                <span className="block truncate text-[13.5px] text-muted">
                  Common site questions and casual chat
                </span>
              </span>
            </button>
          </>
        )}

        <div className="px-4 py-5 text-[12.5px] leading-relaxed text-faint">
          A demo is optional while you wait. If you choose one, matchmaking continues in the
          background and switches to a real person when available. The scripted demo is not a
          real participant.
        </div>

        <section className="border-t border-line px-3 py-3" aria-labelledby="people-online">
          <h2 id="people-online" className="mb-2 px-1 text-[13px] font-semibold text-ink">
            People sharing notes <span className="num text-muted">{noteSharers.length}</span>
          </h2>
          {noteSharers.length === 0 ? (
            <p className="px-1 py-2 text-[12.5px] text-muted">No one has shared a note yet.</p>
          ) : (
            <div className="space-y-2">
              {noteSharers.map((person) => {
                const busy = person.state === "chat";
                const outgoingInvite = state.outgoingInvite;
                const pending = outgoingInvite?.targetId === person.id;
                const inviteDisabled =
                  inChat ||
                  busy ||
                  !state.connected ||
                  Boolean(state.incomingInvite) ||
                  Boolean(state.outgoingInvite);
                return (
                  <div key={person.id} className="rounded-xl border border-line bg-card p-2.5">
                    <button
                      type="button"
                      onClick={() => onStart({ type: "invite", targetId: person.id })}
                      disabled={inviteDisabled}
                      aria-label={`Request chat with ${person.alias}${busy ? ", in chat" : ""}`}
                      className="w-full text-left disabled:cursor-not-allowed disabled:opacity-65"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-medium text-ink">{person.alias}</span>
                        <span className="flex-none text-[11px] text-muted">
                          {busy ? "In chat" : person.state === "queue" ? "Waiting" : "Available"}
                        </span>
                      </span>
                      <span className="mt-1 block break-words text-[12px] leading-relaxed text-muted">
                        {person.note || "No note shared"}
                      </span>
                      <span className="mt-1 block text-[11px] font-medium text-accent">
                        {busy ? "Unavailable" : pending ? "Invite sent" : "Tap to request a chat"}
                      </span>
                    </button>
                    {pending && outgoingInvite && (
                      <button
                        type="button"
                        onClick={() => void cancelInvite(outgoingInvite.id)}
                        className="mt-1 text-[11px] text-muted underline underline-offset-2 hover:text-ink"
                      >
                        Cancel invite
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {state.error && !shouldHideLocalRedisConfigurationError(state.error) && (
            <p role="alert" className="mt-3 rounded-lg bg-bad/5 px-2.5 py-2 text-[12px] text-bad">
              <button onClick={clearError} className="text-left">{state.error}</button>
            </p>
          )}
        </section>
      </div>

      {/* own profile */}
      <div className="flex flex-none items-center gap-3 border-t border-line bg-card px-3 py-2.5">
        <span className="avatar h-9 w-9 text-[14px]">{initial(state.you?.alias ?? "?")}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium">
            {state.you?.alias ?? "—"}
          </span>
          <span className="block truncate text-[12px] text-faint">
            Anonymous session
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
  const { state, restored, startGuest } = relay;
  const router = useRouter();
  const [entryError, setEntryError] = useState<string | null>(null);
  const [entryRetry, setEntryRetry] = useState(0);
  const [pledgeOpen, setPledgeOpen] = useState(false);
  const [pledgeChecked, setPledgeChecked] = useState(false);
  const [pledgeError, setPledgeError] = useState<string | null>(null);
  const [pledgeSaving, setPledgeSaving] = useState(false);
  const [pendingStart, setPendingStart] = useState<StartAction | null>(null);
  const startingGuest = useRef(false);
  const pledgedToken = useRef<string | null>(null);
  const pledgeAttempt = useRef(0);

  useEffect(() => {
    if (state.token) {
      startingGuest.current = false;
      return;
    }
    if (!restored || startingGuest.current) return;

    startingGuest.current = true;
    void startGuest().catch((error: unknown) => {
      startingGuest.current = false;
      setEntryError(error instanceof Error ? error.message : "Could not start an anonymous session.");
    });
  }, [entryRetry, restored, startGuest, state.token]);

  const inChat = state.phase === "chat";

  const hasPledged = () => {
    if (!state.token) return false;
    if (pledgedToken.current === state.token) return true;
    try {
      if (sessionStorage.getItem(PLEDGE_KEY) === state.token) {
        pledgedToken.current = state.token;
        return true;
      }
    } catch { /* ignore unavailable session storage */ }
    return false;
  };

  const runStart = (action: StartAction) => {
    switch (action.type) {
      case "queue":
        void relay.findChat();
        break;
      case "skip":
        void relay.skip();
        break;
      case "demo":
        void relay.demo().then((result) => {
          if (result) relay.dismissDemoOffer();
        });
        break;
      case "invite":
        void relay.inviteUser(action.targetId);
        break;
      case "accept-invite":
        void relay.respondInvite(action.inviteId, true);
        break;
    }
  };

  const requestStart = (action: StartAction) => {
    if (hasPledged()) {
      runStart(action);
      return;
    }
    setPendingStart(action);
    setPledgeChecked(false);
    setPledgeError(null);
    setPledgeSaving(false);
    pledgeAttempt.current += 1;
    setPledgeOpen(true);
  };

  const confirmPledge = async () => {
    if (!pledgeChecked || !pendingStart || !state.token) return;
    const attempt = ++pledgeAttempt.current;
    const action = pendingStart;
    setPledgeSaving(true);
    try {
      const result = await relay.pledge();
      if (attempt !== pledgeAttempt.current) return;
      if (!result) {
        setPledgeError("Could not confirm your pledge. Please try again.");
        return;
      }

      pledgedToken.current = state.token;
      try {
        sessionStorage.setItem(PLEDGE_KEY, state.token);
      } catch { /* the in-memory consent still applies for this render */ }
      setPendingStart(null);
      setPledgeOpen(false);
      setPledgeChecked(false);
      setPledgeError(null);
      runStart(action);
    } finally {
      if (attempt === pledgeAttempt.current) setPledgeSaving(false);
    }
  };

  const cancelPledge = () => {
    pledgeAttempt.current += 1;
    setPendingStart(null);
    setPledgeOpen(false);
    setPledgeChecked(false);
    setPledgeError(null);
    setPledgeSaving(false);
  };

  if (!restored || (!state.token && !entryError)) {
    return (
      <>
        <Header online={0} />
        <main className="flex items-center justify-center px-4 py-24">
          <div className="spinner" />
        </main>
      </>
    );
  }

  if (!state.token) {
    return (
      <>
        <Header online={0} />
        <main className="flex min-h-[calc(100dvh-3.5rem)] flex-col items-center justify-center gap-4 px-4">
          {entryError && !shouldHideLocalRedisConfigurationError(entryError) && (
            <p role="alert" className="text-center text-[14px] text-bad">{entryError}</p>
          )}
          <button
            onClick={() => {
              setEntryError(null);
              startingGuest.current = false;
              setEntryRetry((retry) => retry + 1);
            }}
            className="btn btn-primary"
          >
            Try again
          </button>
        </main>
      </>
    );
  }

  return (
    <>
      <Header
        online={state.counts.online}
        searching={state.counts.searching}
        chatting={state.counts.chatting}
      />

      <main className="fixed inset-x-0 bottom-0 top-[57px] mx-auto flex min-h-0 max-w-[1400px] overflow-hidden">
        <aside
          className={`min-h-0 w-full flex-col border-r border-line bg-card lg:flex lg:w-[24rem] xl:w-[26rem] ${
            inChat ? "hidden" : "flex"
          }`}
        >
          <ChatList relay={relay} inChat={inChat} onStart={requestStart} />
        </aside>

        <section
          className={`min-h-0 min-w-0 flex-1 flex-col ${inChat ? "flex" : "hidden lg:flex"}`}
        >
          {inChat ? (
            <Conversation
              key={state.roomId ?? "chat"}
              relay={relay}
              onSkip={() => requestStart({ type: "skip" })}
            />
          ) : (
            <Splash />
          )}
        </section>
      </main>

      {state.toast && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed left-1/2 top-[8.5rem] z-50 w-max max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full border border-line bg-card px-4 py-2.5 text-center text-[13px] font-medium text-ink shadow-lg"
        >
          {state.toast}
        </div>
      )}

      {state.incomingInvite && (
        <section
          role="alert"
          aria-label="Chat invite"
          className="fixed left-1/2 top-[4.25rem] z-50 w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 rounded-2xl border border-line bg-card px-4 py-3 shadow-xl"
        >
          <p className="text-[13.5px] font-semibold text-ink">
            {state.incomingInvite.alias} wants to chat
          </p>
          <p className="mt-1 break-words text-[12.5px] text-muted">
            {state.incomingInvite.note || "No note shared"}
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button
              onClick={() => {
                const invite = state.incomingInvite;
                if (invite) void relay.respondInvite(invite.id, false);
              }}
              className="btn btn-ghost px-3 py-1.5 text-[12px]"
            >
              Decline
            </button>
            <button
              onClick={() => {
                const invite = state.incomingInvite;
                if (invite) requestStart({ type: "accept-invite", inviteId: invite.id });
              }}
              className="btn btn-primary px-3 py-1.5 text-[12px]"
            >
              Accept
            </button>
          </div>
        </section>
      )}

      {state.outgoingInvite && (
        <div
          role="status"
          className="fixed left-1/2 top-[4.25rem] z-50 flex w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 items-center justify-between gap-3 rounded-2xl border border-line bg-card px-4 py-3 shadow-xl"
        >
          <p className="min-w-0 text-[13px] text-muted">
            Waiting for <span className="font-semibold text-ink">{state.outgoingInvite.alias}</span>
          </p>
          <button
            onClick={() => {
              const invite = state.outgoingInvite;
              if (invite) void relay.cancelInvite(invite.id);
            }}
            className="btn btn-ghost flex-none px-3 py-1.5 text-[12px]"
          >
            Cancel
          </button>
        </div>
      )}

      {state.partnerLeft && (
        <div className="pointer-events-none fixed inset-x-0 bottom-3 z-50 px-3 sm:bottom-5 sm:px-5">
          <section
            role="region"
            aria-label="Partner left"
            className="pointer-events-auto mx-auto flex max-w-xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-card px-4 py-3.5 shadow-xl"
          >
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-ink">Your partner left</p>
              <p className="mt-0.5 truncate text-[12.5px] text-muted">{state.partnerLeft}</p>
            </div>
            <div className="flex flex-none gap-2">
              <button
                onClick={() => {
                  relay.dismissPartnerLeft();
                  try {
                    sessionStorage.removeItem(PLEDGE_KEY);
                  } catch { /* ignore unavailable session storage */ }
                  pledgedToken.current = null;
                  void relay.logout();
                  router.push("/");
                }}
                className="btn btn-ghost px-3 py-2 text-[13px]"
              >
                Home
              </button>
              <button
                onClick={() => {
                  relay.dismissPartnerLeft();
                  requestStart({ type: "queue" });
                }}
                className="btn btn-primary px-3 py-2 text-[13px]"
              >
                Next Chat
              </button>
            </div>
          </section>
        </div>
      )}

      {state.demoOfferVisible && !state.incomingInvite && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/20 px-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="demo-offer-title"
        >
          <div className="w-full max-w-sm rounded-2xl border border-line bg-card p-5 shadow-2xl">
            <h2 id="demo-offer-title" className="font-display text-[18px] font-semibold">
              No one is available right now
            </h2>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">
              Would you like to chat with a Demo Partner while you wait? We&apos;ll keep looking
              for a real person in the background.
            </p>
            {state.error && <p role="alert" className="mt-3 text-[13px] text-bad">{state.error}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={relay.dismissDemoOffer}
                className="btn btn-ghost px-4 py-2 text-[13px]"
              >
                Keep Waiting
              </button>
              <button
                onClick={async () => {
                  requestStart({ type: "demo" });
                }}
                className="btn btn-primary px-4 py-2 text-[13px]"
              >
                Try Demo
              </button>
            </div>
          </div>
        </div>
      )}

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

      {pledgeOpen && pendingStart && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-black/25 px-4">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="respect-pledge-title"
            className="w-full max-w-sm rounded-2xl border border-line bg-card p-5 shadow-2xl"
          >
            <h2 id="respect-pledge-title" className="font-display text-[18px] font-semibold">
              Start with respect
            </h2>
            <p className="mt-2 text-[14px] leading-relaxed text-muted">
              Help keep this anonymous space welcoming for everyone. This pledge applies to
              this anonymous session.
            </p>
            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-[13px] leading-relaxed text-ink">
              <input
                type="checkbox"
                required
                checked={pledgeChecked}
                disabled={pledgeSaving}
                onChange={(event) => {
                  setPledgeChecked(event.target.checked);
                  setPledgeError(null);
                }}
                className="mt-1 h-4 w-4 flex-none accent-accent"
              />
              <span>I will be humble and do not say any bad word type message.</span>
            </label>
            {pledgeError && (
              <p role="alert" className="mt-3 text-[12px] text-bad">
                {pledgeError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={cancelPledge}
                className="btn btn-ghost px-4 py-2 text-[13px]"
              >
                Cancel
              </button>
              <button
                onClick={confirmPledge}
                disabled={!pledgeChecked || pledgeSaving}
                className="btn btn-primary px-4 py-2 text-[13px]"
              >
                {pledgeSaving ? "Continuing…" : "Continue"}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
