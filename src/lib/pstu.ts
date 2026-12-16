/**
 * ─────────────────────────────────────────────────────────────────────────────
 * PSTU ROLL NUMBER PARSER / VALIDATOR
 * ─────────────────────────────────────────────────────────────────────────────
 * Roll structure:  SSFFRRR   (7 digits)
 *   SS  2-digit session code      20  -> 2020–21
 *   FF  2-digit faculty code      01..10
 *   RRR 3-digit roll number       001
 *
 * Shared by client (live decoding readout) and server (authoritative check).
 * Pure, dependency-free, deterministic.
 * ─────────────────────────────────────────────────────────────────────────────
 */

export interface ProgrammeRange {
  code: string;
  label: string;
  short: string;
  from: number;
  to: number;
}

export interface FacultyDef {
  code: string;
  abbr: string;
  name: string;
  campus?: string;
  /** Faculty 04 carries two degree tracks over one shared FF prefix. */
  programmes?: ProgrammeRange[];
}

/**
 * Faculty 04 — Animal Science & Veterinary Medicine (Babuganj Campus).
 * Shared `04` prefix, disambiguated by the RRR roll range.
 * CONFIGURE THESE RANGES HERE if the registrar publishes different bands.
 */
const FACULTY_04_PROGRAMMES: ProgrammeRange[] = [
  { code: "DVM", label: "Doctor of Veterinary Medicine", short: "DVM", from: 1, to: 175 },
  { code: "AH", label: "B.Sc. in Animal Husbandry", short: "AH", from: 176, to: 400 },
];

export const FACULTIES: FacultyDef[] = [
  { code: "01", abbr: "AGR", name: "Faculty of Agriculture" },
  { code: "02", abbr: "CSE", name: "Faculty of Computer Science and Engineering" },
  { code: "03", abbr: "BBA", name: "Faculty of Business Administration" },
  {
    code: "04",
    abbr: "ASVM",
    name: "Faculty of Animal Science and Veterinary Medicine",
    campus: "Babuganj Campus",
    programmes: FACULTY_04_PROGRAMMES,
  },
  { code: "05", abbr: "FIS", name: "Faculty of Fisheries" },
  { code: "06", abbr: "ESDM", name: "Faculty of Environmental Science and Disaster Management" },
  { code: "07", abbr: "NFS", name: "Faculty of Nutrition and Food Science" },
  { code: "08", abbr: "LLA", name: "Faculty of Law and Land Administration" },
  { code: "09", abbr: "OCN", name: "Faculty of Oceanography" },
  { code: "10", abbr: "ENG", name: "Faculty of Engineering" },
];

export const FACULTY_BY_CODE: Record<string, FacultyDef> = Object.fromEntries(
  FACULTIES.map((f) => [f.code, f]),
);

/** Earliest academic session PSTU recognises. */
export const MIN_SESSION_YEAR = 1998;

export function currentYear(): number {
  return new Date().getFullYear();
}

/** Digits only, capped at 7. */
export function normaliseRoll(input: string): string {
  return input.replace(/[^0-9]/g, "").slice(0, 7);
}

export interface RollSegments {
  digits: string;
  session: string;
  faculty: string;
  roll: string;
}

export function rollSegments(input: string): RollSegments {
  const digits = normaliseRoll(input);
  return {
    digits,
    session: digits.slice(0, 2),
    faculty: digits.slice(2, 4),
    roll: digits.slice(4, 7),
  };
}

/** `20` -> `2020–21`. Codes 80–99 map to 1980–1999. */
export function sessionStartYear(ss: string): number {
  const n = Number.parseInt(ss, 10);
  if (Number.isNaN(n)) return NaN;
  return n <= 79 ? 2000 + n : 1900 + n;
}

export function sessionLabel(ss: string): string {
  const start = sessionStartYear(ss);
  if (Number.isNaN(start)) return "––––";
  return `${start}–${String((start + 1) % 100).padStart(2, "0")}`;
}

/** Resolve the DVM / AH track for faculty 04 from the RRR band. */
export function resolveProgramme(rrr: number): ProgrammeRange | undefined {
  return FACULTY_04_PROGRAMMES.find((p) => rrr >= p.from && rrr <= p.to);
}

export function programmeRangeSummary(f: FacultyDef): string {
  if (!f.programmes?.length) return "";
  return f.programmes.map((p) => `${p.short} ${pad3(p.from)}–${pad3(p.to)}`).join("  ·  ");
}

export function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

export interface ParsedRoll {
  digits: string;
  session: string;
  sessionLabel: string;
  sessionStartYear: number;
  faculty: string;
  roll: string;
  rollNum: number;
  facultyDef: FacultyDef;
  programme?: ProgrammeRange;
}

export type ValidationFailure = {
  ok: false;
  error: string;
  field: "format" | "session" | "faculty" | "programme";
};

export type ValidationSuccess = {
  ok: true;
  parsed: ParsedRoll;
  warning?: string;
};

export type ValidationResult = ValidationSuccess | ValidationFailure;

export interface ValidateOptions {
  /** The faculty the student picked in the UI — must agree with FF. */
  faculty?: string | null;
  /** Only meaningful for faculty 04. */
  programme?: string | null;
  /** Set false when we only want a structural preview (no cross-field checks). */
  strict?: boolean;
}

/**
 * Full authoritative validation. Returns precise, actionable messages —
 * never a generic "invalid roll number".
 */
export function validateRoll(input: string, opts: ValidateOptions = {}): ValidationResult {
  const { digits, session, faculty, roll } = rollSegments(input);
  const strict = opts.strict !== false;

  if (digits.length !== 7) {
    return {
      ok: false,
      field: "format",
      error:
        digits.length === 0
          ? "Enter your 7-digit PSTU roll number in the format SSFFRRR."
          : `Roll number is ${digits.length}/7 digits — the format is SSFFRRR (e.g. 2002001).`,
    };
  }

  const startYear = sessionStartYear(session);
  if (Number.isNaN(startYear)) {
    return { ok: false, field: "session", error: `Session code "${session}" is not numeric.` };
  }
  if (startYear < MIN_SESSION_YEAR || startYear > currentYear()) {
    return {
      ok: false,
      field: "session",
      error: `Session code ${session} resolves to ${sessionLabel(session)}, which falls outside recognised PSTU sessions (${MIN_SESSION_YEAR}–${currentYear()}). Check your roll number.`,
    };
  }

  const facultyDef = FACULTY_BY_CODE[faculty];
  if (!facultyDef) {
    return {
      ok: false,
      field: "faculty",
      error: `Faculty code ${faculty} is not one of PSTU's ten faculties (01–10).`,
    };
  }

  const rollNum = Number.parseInt(roll, 10);

  const parsed: ParsedRoll = {
    digits,
    session,
    sessionLabel: sessionLabel(session),
    sessionStartYear: startYear,
    faculty,
    roll,
    rollNum,
    facultyDef,
  };

  if (!strict) return { ok: true, parsed };

  const selected = opts.faculty ? FACULTY_BY_CODE[opts.faculty] : null;
  if (selected && selected.code !== facultyDef.code) {
    return {
      ok: false,
      field: "faculty",
      error: `Mismatch: roll ${digits} encodes faculty ${facultyDef.code} — ${facultyDef.name} — but you selected ${selected.code} — ${selected.name}. Pick the faculty printed on your roll.`,
    };
  }

  if (facultyDef.programmes?.length) {
    const resolved = resolveProgramme(rollNum);
    const chosen = opts.programme
      ? facultyDef.programmes.find((p) => p.code === opts.programme)
      : null;

    if (!resolved) {
      if (!chosen) {
        const summary = programmeRangeSummary(facultyDef);
        return {
          ok: false,
          field: "programme",
          error: `Roll ${digits} has RRR = ${roll}, which sits outside the configured Faculty 04 bands (${summary}). Select your degree track explicitly to continue.`,
        };
      }
      parsed.programme = chosen;
      return {
        ok: true,
        parsed,
        warning: `RRR = ${roll} lies outside the configured ${chosen.short} band (${pad3(chosen.from)}–${pad3(chosen.to)}). Accepted on your explicit selection — please confirm your roll with the registrar.`,
      };
    }

    if (chosen && chosen.code !== resolved.code) {
      return {
        ok: false,
        field: "programme",
        error: `Mismatch: roll ${digits} falls in the ${resolved.short} range (${pad3(resolved.from)}–${pad3(resolved.to)}), which is ${resolved.label}, but you selected ${chosen.short} — ${chosen.label}.`,
      };
    }

    parsed.programme = resolved;
    return { ok: true, parsed };
  }

  return { ok: true, parsed };
}


