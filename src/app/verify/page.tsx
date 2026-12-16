"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Header } from "@/components/Header";
import { FACULTY_BY_CODE, validateRoll } from "@/lib/pstu";
import { usePresence, useRelay } from "@/lib/useRelay";

/** One message. No decoding, no mismatch detail — nothing that hints. */
const REJECTED = "The roll number doesn't match the faculty code.";

/** Step 2 of 2 — the gate. */
export default function VerifyPage() {
  const relay = useRelay();
  const router = useRouter();
  const presence = usePresence(!relay.state.token);
  const online = relay.state.token ? relay.state.counts.online : presence.online;

  const [faculty, setFaculty] = useState<string | null>(null);
  const [roll, setRoll] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bootRef = useRef(false);

  const def = faculty ? FACULTY_BY_CODE[faculty] : null;

  async function submit(r: string, f: string) {
    const check = validateRoll(r, { faculty: f });
    if (!check.ok) {
      setError(REJECTED);
      return false;
    }
    setBusy(true);
    setError(null);
    try {
      await relay.authenticate({
        roll: r,
        faculty: f,
        programme: check.parsed.programme?.code ?? null,
      });
      router.push("/chat");
      return true;
    } catch {
      setError(REJECTED);
      setBusy(false);
      return false;
    }
  }

  /* Read ?faculty=… (and the optional auto-verify used by "Open a 2nd window"). */
  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;

    const q = new URLSearchParams(window.location.search);
    const f = q.get("faculty") ?? "";
    if (!FACULTY_BY_CODE[f]) {
      router.replace("/auth");
      return;
    }
    setFaculty(f);

    const r = (q.get("roll") ?? "").replace(/[^0-9]/g, "").slice(0, 7);
    setRoll(r);
    if (q.get("auto") === "1" && r.length === 7) void submit(r, f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !faculty) return;
    void submit(roll, faculty);
  }

  if (!faculty) {
    return (
      <>
        <Header online={online} />
        <main className="grid min-h-[calc(100dvh-3.5rem)] place-items-center">
          <span className="spinner" />
        </main>
      </>
    );
  }

  return (
    <>
      <Header online={online} />

      <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-[26rem] flex-col justify-center px-4 py-12">
        <div className="flex items-center gap-3">
          <img src="/logo.png" alt="Find me in PSTU" className="h-[38px] w-[38px] flex-none" />
          <span className="h-8 w-px bg-line" />
          <span className="grid h-12 w-12 flex-none place-items-center overflow-hidden rounded-full border border-line bg-white">
            <img
              src="images/pstu-logo.png"
              alt="Patuakhali Science and Technology University"
              className="h-11 w-11 object-contain"
            />
          </span>
          <span className="label leading-relaxed">
            PSTU students
            <br />
            only
          </span>
        </div>

        <span className="label mt-9">Step 2 of 2 — Roll verification</span>
        <h1 className="font-display mt-2.5 text-[26px] font-semibold tracking-[-0.02em]">
          Enter your roll number
        </h1>

        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-line bg-card px-3.5 py-2.5">
          <span className="min-w-0 truncate text-[13.5px] text-muted">
            {def?.name ?? "Faculty"}
          </span>
          <Link
            href="/auth"
            className="flex-none text-[12.5px] font-medium text-accent underline underline-offset-2"
          >
            Change
          </Link>
        </div>

        <form onSubmit={onSubmit}>
          <input
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            placeholder="Roll number"
            value={roll}
            onChange={(e) => {
              setRoll(e.target.value.replace(/[^0-9]/g, "").slice(0, 7));
              if (error) setError(null);
            }}
            className="input num mt-4 text-[22px] font-semibold tracking-[0.18em]"
            style={{ caretColor: "var(--c-accent)" }}
            aria-invalid={error ? true : undefined}
          />

          {error && (
            <p
              role="alert"
              className="mt-4 flex items-center gap-2.5 rounded-xl border border-bad/40 bg-bad/5 px-3.5 py-3 text-[14px] font-medium text-bad"
            >
              <span className="dot flex-none" style={{ background: "var(--c-bad)" }} />
              {error}
            </p>
          )}

          <button type="submit" disabled={busy} className="btn btn-primary mt-5 w-full">
            {busy ? "Verifying…" : "Verify"}
            {!busy && <ChevronRight size={16} strokeWidth={2.4} />}
          </button>
        </form>

        <p className="mt-6 text-[12.5px] leading-relaxed text-faint">
          Your roll is hashed with SHA-256 and never shown to a chat partner.
        </p>
      </main>
    </>
  );
}
