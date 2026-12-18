"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Clock3, MessageCircle, Moon, Sun } from "lucide-react";
import { Wordmark } from "./Wordmark";

interface HeaderProps {
  online: number;
  searching?: number;
  chatting?: number;
}

export function Header({ online, searching = 0, chatting = 0 }: HeaderProps) {
  const [theme, setTheme] = useState<"dark" | "light">("light");

  useEffect(() => {
    const t = document.documentElement.getAttribute("data-theme");
    if (t === "light" || t === "dark") setTheme(t);
  }, []);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("pstu.theme", next);
    } catch {
      /* ignore */
    }
  };

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-card">
      <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-3 px-3 sm:px-4">
        <Link href="/" className="flex items-center gap-2.5">
          <img src="/logo.png" alt="Find me in PSTU" className="h-[30px] w-[30px] flex-none" />
          <span className="leading-none">
            <Wordmark className="block text-[15.5px]" />
            <span className="mt-0.5 block text-[11.5px] text-faint">
              Patuakhali Science &amp; Technology University
            </span>
          </span>
        </Link>

        <div className="ml-auto flex items-center gap-1.5">
          <div
            aria-label={`${online} online, ${searching} waiting, ${chatting} in chat`}
            className="mr-1 flex items-center gap-2 rounded-full bg-accent/10 px-2.5 py-1.5 text-[11.5px] font-medium text-accent sm:gap-2.5"
          >
            <span title="Online" className="inline-flex items-center gap-1">
              <span className="dot dot-live" />
              <span className="num">{online}</span>
              <span className="hidden md:inline">online</span>
            </span>
            <span aria-hidden="true" className="text-accent/60">·</span>
            <span title="Waiting" className="inline-flex items-center gap-1">
              <Clock3 size={13} aria-hidden="true" />
              <span className="num">{searching}</span>
              <span className="hidden md:inline">waiting</span>
            </span>
            <span aria-hidden="true" className="text-accent/60">·</span>
            <span title="People in chats" className="inline-flex items-center gap-1">
              <MessageCircle size={13} aria-hidden="true" />
              <span className="num">{chatting}</span>
              <span className="hidden md:inline">in chat</span>
            </span>
          </div>
          <button onClick={toggle} aria-label="Toggle theme" className="iconbtn">
            {theme === "dark" ? (
              <Sun size={16} strokeWidth={1.8} />
            ) : (
              <Moon size={16} strokeWidth={1.8} />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
