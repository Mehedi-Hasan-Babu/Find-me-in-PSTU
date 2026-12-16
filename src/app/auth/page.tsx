"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Header } from "@/components/Header";
import { FACULTIES } from "@/lib/pstu";
import { usePresence, useRelay } from "@/lib/useRelay";

/** Step 1 of 2 — pick a faculty, then continue to roll verification. */
export default function AuthPage() {
  const relay = useRelay();
  const router = useRouter();
  const presence = usePresence(!relay.state.token);
  const online = relay.state.token ? relay.state.counts.online : presence.online;

  const [faculty, setFaculty] = useState("");

  /* Already verified? go straight through. */
  useEffect(() => {
    if (relay.state.token) router.replace("/chat");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relay.state.token]);

  const go = () => {
    if (!faculty) return;
    router.push(`/verify?faculty=${faculty}`);
  };

  return (
    <>
      <Header online={online} />

      <main className="mx-auto flex min-h-[calc(100dvh-3.5rem)] max-w-[26rem] flex-col justify-center px-4 py-12">
        <div className="flex items-center gap-3">
          <img src="/logo.png" alt="Find me in PSTU" className="h-[38px] w-[38px] flex-none" />
          <span className="h-8 w-px bg-line" />
          <span className="grid h-12 w-12 flex-none place-items-center overflow-hidden rounded-full border border-line bg-white">
            <img
              src="/images/pstu-logo.png"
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

        <span className="label mt-9">Step 1 of 2 — Faculty</span>
        <h1 className="font-display mt-2.5 text-[26px] font-semibold tracking-[-0.02em]">
          Which faculty are you in?
        </h1>

        <select
          aria-label="Faculty"
          value={faculty}
          onChange={(e) => setFaculty(e.target.value)}
          className="input mt-6 py-3 text-[15px]"
        >
          <option value="">Select faculty…</option>
          {FACULTIES.map((f) => (
            <option key={f.code} value={f.code}>
              {f.code} — {f.name}
            </option>
          ))}
        </select>

        <button onClick={go} disabled={!faculty} className="btn btn-primary mt-5 w-full">
          Continue <ChevronRight size={16} strokeWidth={2.4} />
        </button>

        <p className="mt-6 text-[12.5px] leading-relaxed text-faint">
          Next you will verify your roll number against this faculty.
          {"  "}
          <Link href="/" className="underline underline-offset-2 hover:text-ink">
            Back
          </Link>
        </p>
      </main>
    </>
  );
}
