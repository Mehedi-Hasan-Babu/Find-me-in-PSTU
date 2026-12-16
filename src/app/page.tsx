"use client";

import Link from "next/link";
import { Header } from "@/components/Header";
import { Wordmark } from "@/components/Wordmark";
import { usePresence, useRelay } from "@/lib/useRelay";

export default function IntroPage() {
  const relay = useRelay();
  const presence = usePresence(!relay.state.token);
  const online = relay.state.token ? relay.state.counts.online : presence.online;
  const signedIn = Boolean(relay.state.token);

  return (
    <>
      <Header online={online} />

      <main className="mx-auto max-w-3xl px-4">
        {/* both marks — ours, and the institute this is built for */}
        <div className="flex flex-wrap items-center gap-4 pt-10 sm:pt-16">
          <img src="/logo.svg" alt="Find me in PSTU" className="h-[52px] w-[52px] flex-none" />
          <span className="hidden h-12 w-px bg-line sm:block" />
          <span className="grid h-16 w-16 flex-none place-items-center overflow-hidden rounded-full border border-line bg-white">
            <img
              src="images/pstu-logo.png"
              alt="Patuakhali Science and Technology University"
              className="h-14 w-14 object-contain"
            />
          </span>
          <span className="label leading-relaxed">
            Patuakhali Science and Technology University
            <br />
            <span className="text-accent">Verified students only</span>
          </span>
        </div>

        <h1 className="mt-8 text-[clamp(2.1rem,6vw,3.4rem)] leading-[1.05]">
          <Wordmark className="leading-[1.05]" />
        </h1>

        <p className="mt-5 max-w-lg text-[16.5px] leading-relaxed text-muted">
          Pick your faculty, verify your roll number, and get paired with a random verified
          classmate. No names, no profiles, no saved history.
        </p>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Link href={signedIn ? "/chat" : "/auth"} className="btn btn-primary px-7">
            {signedIn ? "Open chat" : "Get started"}
          </Link>
          <span className="text-[13.5px] text-faint">Two steps. About ten seconds.</span>
        </div>

        <figure className="mt-10 overflow-hidden rounded-2xl border border-line">
          <img
            src="images/pstu-photo.jpg"
            alt="Aerial view of the Patuakhali Science and Technology University campus at Dumki"
            className="h-48 w-full object-cover sm:h-72"
          />
          <figcaption className="border-t border-line bg-card px-4 py-2 text-[12px] text-faint">
            PSTU main campus, Dumki — Patuakhali
          </figcaption>
        </figure>

        <p className="mt-8 border-t border-line py-6 text-[12.5px] text-faint">
          Roll format SSFFRRR · faculty codes 01–10 · your roll is hashed before storage and
          never shown to a chat partner.
        </p>
      </main>
    </>
  );
}
