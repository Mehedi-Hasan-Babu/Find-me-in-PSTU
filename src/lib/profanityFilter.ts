const FILTERED_TERMS = [
  "fuck",
  "fucker",
  "fucking",
  "motherfucker",
  "shit",
  "bullshit",
  "bitch",
  "bastard",
  "asshole",
  "dick",
  "cunt",
  "whore",
  "slut",
  "son of a bitch",
  "piss off",
  "madarchod",
  "banchod",
  "khanki",
  "magi",
  "haramjada",
  "shala",
  "bal",
  "chod",
  "kutta",
  "মাদারচোদ",
  "বাঞ্চোদ",
  "খানকি",
  "মাগী",
  "হারামজাদা",
  "শালা",
  "বাল",
  "চোদ",
  "কুত্তা",
] as const;

const WORD_CHARACTER = String.raw`[\p{L}\p{M}\p{N}]`;
const SEPARATOR = String.raw`[^\p{L}\p{M}\p{N}]*`;

function mapLeetspeak(value: string): string {
  return value
    .replace(/0/g, "o")
    .replace(/1/g, "i")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t");
}

function makeTermPattern(term: string): RegExp {
  const normalized = mapLeetspeak(term.normalize("NFKC").toLowerCase()).replace(
    /[^\p{L}\p{M}\p{N}]/gu,
    "",
  );
  const letters = Array.from(normalized)
    .map((character) => `${character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}+`)
    .join(SEPARATOR);

  return new RegExp(
    `(?<!${WORD_CHARACTER})${letters}(?!${WORD_CHARACTER})`,
    "iu",
  );
}

const FILTERED_PATTERNS = FILTERED_TERMS.map(makeTermPattern);

export const NOTE_MODERATION_WARNING =
  "Please keep your note respectful—no vulgar or abusive words allowed.";
export const MESSAGE_MODERATION_WARNING =
  "Please keep messages respectful—no vulgar or abusive words allowed.";

export function containsProfanity(value: string): boolean {
  const normalized = mapLeetspeak(value.normalize("NFKC").toLowerCase());
  return FILTERED_PATTERNS.some((pattern) => pattern.test(normalized));
}
