import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { BRAND_DESCRIPTION, BRAND_TITLE } from "@/lib/brand";
import "./globals.css";

export const metadata: Metadata = {
  title: BRAND_TITLE,
  description: BRAND_DESCRIPTION,
  openGraph: { title: BRAND_TITLE, description: BRAND_DESCRIPTION, type: "website" },
};

export const viewport: Viewport = {
  themeColor: "#e7f0fa",
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

const themeScript = `try{
var s=localStorage.getItem("pstu.theme");
if(!s){s=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}
document.documentElement.setAttribute("data-theme",s);
}catch(e){document.documentElement.setAttribute("data-theme","dark");}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
