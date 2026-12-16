"use client";

import Link from "next/link";
import { ArrowDown, ArrowRight, Check, GraduationCap, MessageCircle, ShieldCheck } from "lucide-react";
import { Header } from "@/components/Header";
import { usePresence, useRelay } from "@/lib/useRelay";

const steps = [
  {
    number: "01",
    icon: GraduationCap,
    title: "Verify you're at PSTU",
    description: "Confirm your faculty and roll. Your roll number is never shown to a match.",
  },
  {
    number: "02",
    icon: MessageCircle,
    title: "Meet one person",
    description: "Get paired one-to-one with another verified student. Share details only if you choose.",
  },
  {
    number: "03",
    icon: ShieldCheck,
    title: "Leave whenever",
    description: "End the chat at any time. The room and its messages are cleared when either person leaves.",
  },
];

export default function IntroPage() {
  const relay = useRelay();
  const presence = usePresence(!relay.state.token);
  const online = relay.state.token ? relay.state.counts.online : presence.online;
  const signedIn = Boolean(relay.state.token);

  return (
    <>
      <Header online={online} />

      <main className="mx-auto max-w-6xl px-4 pb-14 sm:px-6 lg:px-8">
        <section
          aria-labelledby="hero-title"
          className="grid items-center gap-12 pb-16 pt-12 sm:pb-20 sm:pt-16 lg:grid-cols-[1.05fr_0.95fr] lg:gap-16 lg:pb-24 lg:pt-20"
        >
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-3 py-1.5 text-[12px] font-medium text-muted shadow-sm">
              <GraduationCap size={15} className="text-accent" aria-hidden="true" />
              Made for PSTU students
              <span className="h-1 w-1 rounded-full bg-line" aria-hidden="true" />
              Roll verified
            </div>

            <h1
              id="hero-title"
              className="mt-7 max-w-[13ch] font-display text-[clamp(2.8rem,7vw,5.25rem)] font-semibold leading-[0.99] tracking-[-0.06em]"
            >
              Say hello to someone new.
              <span className="mt-2 block text-accent">Stay anonymous.</span>
            </h1>

            <p lang="bn" className="mt-6 font-display text-[18px] text-muted sm:text-[20px]">
              কথা বলুন স্বচ্ছন্দে, পরিচয় থাকুক গোপনে।
            </p>
            <p className="mt-3 max-w-xl text-[15.5px] leading-7 text-muted sm:text-[16px]">
              A random one-to-one conversation with another verified PSTU student. No public profiles
              and no saved chat history—just a conversation while you&apos;re here.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href={signedIn ? "/chat" : "/auth"}
                className="btn btn-primary gap-2 px-6 py-3 text-[14px]"
              >
                {signedIn ? "Go to your chat" : "Start a conversation"}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <a
                href="#how-it-works"
                className="btn btn-ghost gap-2 border-transparent px-4 py-3 text-[14px]"
              >
                How it works
                <ArrowDown size={15} aria-hidden="true" />
              </a>
            </div>

            <div className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-[12.5px] text-muted">
              {["No public profile", "One-to-one chat", "Leave whenever"].map((item) => (
                <span key={item} className="inline-flex items-center gap-1.5">
                  <Check size={14} className="text-accent" aria-hidden="true" />
                  {item}
                </span>
              ))}
            </div>
          </div>

          <div className="relative mx-auto w-full max-w-[31rem]">
            <div
              className="absolute -left-7 top-10 h-32 w-32 rounded-full bg-accent/10 blur-3xl sm:-left-10"
              aria-hidden="true"
            />
            <div
              className="absolute -bottom-8 -right-4 h-40 w-40 rounded-full bg-blue-400/10 blur-3xl"
              aria-hidden="true"
            />

            <div className="relative rounded-[1.75rem] border border-line bg-card p-4 shadow-2xl shadow-slate-950/[0.08] sm:p-6">
              <div className="flex items-center justify-between border-b border-line pb-4">
                <div className="flex items-center gap-3">
                  <div className="grid h-10 w-10 place-items-center rounded-2xl bg-accent/10 text-accent">
                    <MessageCircle size={19} aria-hidden="true" />
                  </div>
                  <div>
                    <p className="text-[13px] font-semibold">A little preview</p>
                    <p className="mt-0.5 text-[11px] text-faint">A conversation, not a profile</p>
                  </div>
                </div>
                <span className="rounded-full bg-raised px-2.5 py-1 text-[10px] font-medium uppercase tracking-[0.12em] text-faint">
                  Sample
                </span>
              </div>

              <div
                role="img"
                aria-label="Illustration of a sample conversation"
                className="my-5 flex min-h-60 flex-col justify-center gap-4 rounded-2xl bg-raised/70 p-4 sm:min-h-64 sm:p-5"
              >
                <div className="flex items-center gap-2.5">
                  <span className="avatar h-8 w-8 text-[11px]" aria-hidden="true">M</span>
                  <span className="text-[11px] font-medium text-muted">Mangrove · PSTU student</span>
                </div>
                <div className="max-w-[85%] self-start rounded-2xl rounded-tl-md border border-line bg-card px-4 py-3 text-[13px] leading-5 shadow-sm">
                  Hey! What&apos;s campus like this week?
                </div>
                <div className="max-w-[85%] self-end rounded-2xl rounded-tr-md bg-accent px-4 py-3 text-[13px] leading-5 text-onaccent shadow-sm">
                  Busy, but the tea stall is keeping spirits up 🙂
                </div>
                <div className="flex items-center gap-1.5 pl-1 text-[11px] text-faint">
                  <span className="flex gap-0.5" aria-hidden="true">
                    <span className="h-1 w-1 rounded-full bg-accent/70" />
                    <span className="h-1 w-1 rounded-full bg-accent/70" />
                    <span className="h-1 w-1 rounded-full bg-accent/70" />
                  </span>
                  Just two people talking
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-2xl border border-accent/15 bg-accent/5 px-4 py-3.5">
                <ShieldCheck size={18} className="mt-0.5 flex-none text-accent" aria-hidden="true" />
                <p className="text-[12px] leading-5 text-muted">
                  When either person leaves, the room and its messages are cleared.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="how-it-works" aria-labelledby="steps-title" className="scroll-mt-24">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3 border-t border-line pt-8">
            <div>
              <p className="label">Simple by design</p>
              <h2 id="steps-title" className="mt-2 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                A chat that stays in the moment.
              </h2>
            </div>
            <p className="max-w-sm text-[13px] leading-5 text-muted">
              No feed to scroll, no profile to build. Just meet, talk, and move on when you&apos;re ready.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {steps.map(({ number, icon: Icon, title, description }) => (
              <article key={number} className="rounded-2xl border border-line bg-card p-5 sm:p-6">
                <div className="flex items-center justify-between">
                  <span className="grid h-10 w-10 place-items-center rounded-xl bg-accent/10 text-accent">
                    <Icon size={18} aria-hidden="true" />
                  </span>
                  <span className="num text-[12px] text-faint">{number}</span>
                </div>
                <h3 className="mt-5 text-[15px] font-semibold">{title}</h3>
                <p className="mt-2 text-[13px] leading-6 text-muted">{description}</p>
              </article>
            ))}
          </div>

          <p className="mt-5 flex items-start gap-2 border-b border-line pb-8 text-[12px] leading-5 text-faint">
            <ShieldCheck size={15} className="mt-0.5 flex-none text-accent" aria-hidden="true" />
            Your roll is used to verify eligibility and is never shown to your match. Chat messages
            are held only for the active conversation.
          </p>
        </section>
      </main>
    </>
  );
}
