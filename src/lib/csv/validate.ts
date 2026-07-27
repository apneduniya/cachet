import Papa from "papaparse";

export type RowIssueCode =
  | "DUPLICATE_EMAIL"
  | "INVALID_EMAIL"
  | "MISSING_EMAIL"
  | "MISSING_NAME"
  | "EMPTY_ROW"
  | "NON_LATIN_NAME"
  | "NAME_TOO_LONG";

export interface RowIssue {
  rowNumber: number; // 1-indexed, counting the header as row 0 (so row 1 is the first data row)
  code: RowIssueCode;
  message: string;
  value?: string;
}

export interface ParsedParticipant {
  rowNumber: number;
  name: string;
  email: string;
  normalizedEmail: string; // lowercased, trimmed — the value the DB unique constraint keys on
}

export interface ValidationResult {
  ok: boolean; // false only for conditions that block the whole file
  fatalError?: string;
  totalRows: number;
  participants: ParsedParticipant[]; // rows that will be generated — deduped and structurally valid
  excluded: { rowNumber: number; raw: Record<string, string> }[];
  issues: RowIssue[]; // includes warnings on rows still included in `participants`
  detectedHeaders?: { name: string | null; email: string | null };
}

export interface ValidateCsvOptions {
  /** Explicit column mapping. Skips header auto-detection when provided. */
  headerMap?: { name: string; email: string };
  /** Character-count heuristic for flagging long names before a template exists. Authoritative pixel-width check happens later in lib/pdf/generate.ts against the real field box. */
  longNameThreshold?: number;
}

const NAME_HEADER_CANDIDATES = ["name", "full name", "participant name", "student name", "participant"];
const EMAIL_HEADER_CANDIDATES = ["email", "email address", "e-mail", "e-mail address", "mail"];

const DEFAULT_LONG_NAME_THRESHOLD = 45;

/**
 * Unicode ranges for scripts pdf-lib + @pdf-lib/fontkit cannot correctly shape
 * (no HarfBuzz — see https://github.com/Hopding/pdf-lib/issues, "Replace fontkit
 * with HarfBuzz for better shaping"). Latin (incl. accented) and generic symbols
 * are intentionally excluded — those render fine.
 */
const UNSHAPEABLE_SCRIPT_RANGES: { name: string; pattern: RegExp }[] = [
  { name: "Devanagari", pattern: /[ऀ-ॿ]/ },
  { name: "Bengali", pattern: /[ঀ-৿]/ },
  { name: "Gurmukhi", pattern: /[਀-੿]/ },
  { name: "Gujarati", pattern: /[઀-૿]/ },
  { name: "Oriya", pattern: /[଀-୿]/ },
  { name: "Tamil", pattern: /[஀-௿]/ },
  { name: "Telugu", pattern: /[ఀ-౿]/ },
  { name: "Kannada", pattern: /[ಀ-೿]/ },
  { name: "Malayalam", pattern: /[ഀ-ൿ]/ },
  { name: "Arabic", pattern: /[؀-ۿ]/ },
  { name: "CJK", pattern: /[一-鿿぀-ヿ가-힯]/ },
];

/** Practical (not RFC 5322) email shape check: good enough to catch typos and mangled CSV exports. */
const EMAIL_PATTERN = /^[^\s@.][^\s@]*@[^\s@.][^\s@]*\.[a-zA-Z]{2,}$/;

function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}

function detectScript(name: string): string | null {
  for (const { name: scriptName, pattern } of UNSHAPEABLE_SCRIPT_RANGES) {
    if (pattern.test(name)) return scriptName;
  }
  return null;
}

/** Exported for reuse anywhere else an email needs the same practical (not RFC 5322) shape check -- e.g. org invites. */
export function isValidEmailShape(email: string): boolean {
  if (!EMAIL_PATTERN.test(email)) return false;
  if (email.includes("..")) return false;
  return true;
}

function findHeader(headers: string[], candidates: string[]): string | null {
  const normalized = headers.map((h) => ({ raw: h, lower: h.trim().toLowerCase() }));
  for (const candidate of candidates) {
    const match = normalized.find((h) => h.lower === candidate);
    if (match) return match.raw;
  }
  return null;
}

export function validateCsv(rawInput: string, options: ValidateCsvOptions = {}): ValidationResult {
  const input = stripBom(rawInput).trim();

  if (input.length === 0) {
    return {
      ok: false,
      fatalError: "The CSV file is empty.",
      totalRows: 0,
      participants: [],
      excluded: [],
      issues: [],
    };
  }

  const parsed = Papa.parse<Record<string, string>>(input, {
    header: true,
    skipEmptyLines: false, // we want to see and report fully-blank rows explicitly, not silently drop them
  });

  const headers = parsed.meta.fields ?? [];
  if (headers.length === 0) {
    return {
      ok: false,
      fatalError: "The CSV has no header row.",
      totalRows: 0,
      participants: [],
      excluded: [],
      issues: [],
    };
  }

  const nameHeader = options.headerMap?.name ?? findHeader(headers, NAME_HEADER_CANDIDATES);
  const emailHeader = options.headerMap?.email ?? findHeader(headers, EMAIL_HEADER_CANDIDATES);

  if (!emailHeader) {
    return {
      ok: false,
      fatalError:
        "Could not find an email column automatically. Map the email column explicitly and re-upload.",
      totalRows: parsed.data.length,
      participants: [],
      excluded: [],
      issues: [],
      detectedHeaders: { name: nameHeader, email: emailHeader },
    };
  }

  const threshold = options.longNameThreshold ?? DEFAULT_LONG_NAME_THRESHOLD;
  const issues: RowIssue[] = [];
  const excluded: ValidationResult["excluded"] = [];
  const seenEmails = new Map<string, number>(); // normalizedEmail -> first-seen rowNumber
  const participants: ParsedParticipant[] = [];

  parsed.data.forEach((raw, index) => {
    const rowNumber = index + 1;
    const name = (nameHeader ? raw[nameHeader] : "")?.trim() ?? "";
    const email = (raw[emailHeader] ?? "").trim();

    const allValuesBlank = Object.values(raw).every((v) => (v ?? "").trim() === "");
    if (allValuesBlank) {
      issues.push({ rowNumber, code: "EMPTY_ROW", message: "Row is entirely blank." });
      excluded.push({ rowNumber, raw });
      return;
    }

    if (!email) {
      issues.push({ rowNumber, code: "MISSING_EMAIL", message: "No email value." });
      excluded.push({ rowNumber, raw });
      return;
    }

    if (!isValidEmailShape(email)) {
      issues.push({ rowNumber, code: "INVALID_EMAIL", message: `"${email}" is not a valid email address.`, value: email });
      excluded.push({ rowNumber, raw });
      return;
    }

    if (!name) {
      issues.push({ rowNumber, code: "MISSING_NAME", message: "No name value." });
      excluded.push({ rowNumber, raw });
      return;
    }

    const normalizedEmail = email.toLowerCase();
    const firstSeenRow = seenEmails.get(normalizedEmail);
    if (firstSeenRow !== undefined) {
      issues.push({
        rowNumber,
        code: "DUPLICATE_EMAIL",
        message: `Duplicate of row ${firstSeenRow} (same email, case-insensitive). Row ${firstSeenRow} is kept.`,
        value: email,
      });
      excluded.push({ rowNumber, raw });
      return;
    }
    seenEmails.set(normalizedEmail, rowNumber);

    const script = detectScript(name);
    if (script) {
      issues.push({
        rowNumber,
        code: "NON_LATIN_NAME",
        message: `"${name}" contains ${script} script, which our PDF renderer cannot shape correctly yet. Review the rendered preview before sending, or provide a transliteration.`,
        value: name,
      });
      // Not excluded — organizer decides after seeing the preview. Never render silently, per the durability/verification rule.
    }

    if (name.length > threshold) {
      issues.push({
        rowNumber,
        code: "NAME_TOO_LONG",
        message: `"${name}" is ${name.length} characters; it may overflow the certificate field. The generator will attempt to shrink the font before flagging it again.`,
        value: name,
      });
    }

    participants.push({ rowNumber, name, email, normalizedEmail });
  });

  return {
    ok: true,
    totalRows: parsed.data.length,
    participants,
    excluded,
    issues,
    detectedHeaders: { name: nameHeader, email: emailHeader },
  };
}
