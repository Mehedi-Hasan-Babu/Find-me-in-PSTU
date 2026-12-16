import { BRAND_HIGHLIGHT, BRAND_NAME } from "@/lib/brand";

/**
 * The wordmark. Everything before the highlighted phrase stays in ink, the
 * phrase itself is picked out in the accent green.
 */
export function Wordmark({ className = "" }: { className?: string }) {
  const i = BRAND_HIGHLIGHT ? BRAND_NAME.lastIndexOf(BRAND_HIGHLIGHT) : -1;
  const head = i >= 0 ? BRAND_NAME.slice(0, i).trimEnd() : BRAND_NAME;
  const tail = i >= 0 ? BRAND_NAME.slice(i) : "";

  return (
    <span className={`font-display font-semibold tracking-[-0.015em] ${className}`}>
      {head} {tail && <span className="text-accent">{tail}</span>}
    </span>
  );
}
