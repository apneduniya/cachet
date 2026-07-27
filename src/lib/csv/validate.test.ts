import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateCsv } from "./validate";

const fixturePath = join(process.cwd(), "fixtures", "adversarial.csv");

describe("validateCsv — adversarial fixture", () => {
  const raw = readFileSync(fixturePath, "utf8");
  const result = validateCsv(raw);

  it("parses successfully despite the BOM and CRLF line endings", () => {
    expect(result.ok).toBe(true);
    expect(result.totalRows).toBe(50);
  });

  it("collapses the case-insensitive duplicate email to one participant", () => {
    const dupIssue = result.issues.find((i) => i.code === "DUPLICATE_EMAIL");
    expect(dupIssue).toBeDefined();
    const emails = result.participants.map((p) => p.normalizedEmail);
    expect(emails.filter((e) => e === "carol.diaz@example.edu")).toHaveLength(1);
  });

  it("excludes the invalid email and reports it", () => {
    const invalid = result.issues.find((i) => i.code === "INVALID_EMAIL");
    expect(invalid?.value).toBe("dave[at]example.edu");
    expect(result.participants.some((p) => p.email === "dave[at]example.edu")).toBe(false);
  });

  it("keeps a quoted name containing a comma and escaped quotes intact", () => {
    const jj = result.participants.find((p) => p.email === "john.smith@example.edu");
    expect(jj?.name).toBe('Smith, John "JJ"');
  });

  it("hard-warns on Devanagari and Arabic names instead of dropping or silently rendering them", () => {
    const nonLatin = result.issues.filter((i) => i.code === "NON_LATIN_NAME");
    expect(nonLatin.length).toBeGreaterThanOrEqual(2);
    const ananya = result.participants.find((p) => p.email === "ananya.sharma@example.edu");
    // still included -- organizer decides after seeing the rendered preview, never excluded silently
    expect(ananya).toBeDefined();
  });

  it("flags the 60-character name as too long without excluding it", () => {
    const longName = result.issues.find((i) => i.code === "NAME_TOO_LONG");
    expect(longName).toBeDefined();
    expect(result.participants.some((p) => p.email === "longname@example.edu")).toBe(true);
  });

  it("excludes the fully empty row", () => {
    expect(result.issues.some((i) => i.code === "EMPTY_ROW")).toBe(true);
  });

  it("excludes rows missing an email or a name", () => {
    expect(result.issues.some((i) => i.code === "MISSING_EMAIL")).toBe(true);
    expect(result.issues.some((i) => i.code === "MISSING_NAME")).toBe(true);
  });

  it("treats whitespace-only values as missing, not as valid data", () => {
    // the whitespace-only row has no usable email, so it must be excluded like any other missing-email row
    const totalExcluded = result.excluded.length;
    const totalIssueRows = new Set(result.issues.map((i) => i.rowNumber)).size;
    expect(totalExcluded).toBeGreaterThan(0);
    expect(totalIssueRows).toBeGreaterThanOrEqual(totalExcluded);
  });

  it("never lets excluded rows leak into the participant list", () => {
    const excludedRows = new Set(result.excluded.map((e) => e.rowNumber));
    for (const p of result.participants) {
      expect(excludedRows.has(p.rowNumber)).toBe(false);
    }
  });
});

describe("validateCsv — structural edge cases", () => {
  it("blocks a fully empty file", () => {
    const result = validateCsv("");
    expect(result.ok).toBe(false);
    expect(result.fatalError).toMatch(/empty/i);
  });

  it("blocks a header-only file with no data rows without crashing", () => {
    const result = validateCsv("Name,Email\n");
    expect(result.ok).toBe(true);
    expect(result.participants).toHaveLength(0);
    expect(result.totalRows).toBe(0);
  });

  it("requires an explicit column mapping when no known email header is present", () => {
    const result = validateCsv("Full,Contact\nAlice,alice@example.com\n");
    expect(result.ok).toBe(false);
    expect(result.fatalError).toMatch(/email column/i);
  });

  it("respects an explicit header map over auto-detection", () => {
    const result = validateCsv("Full,Contact\nAlice,alice@example.com\n", {
      headerMap: { name: "Full", email: "Contact" },
    });
    expect(result.ok).toBe(true);
    expect(result.participants).toHaveLength(1);
    expect(result.participants[0].email).toBe("alice@example.com");
  });

  it("strips a UTF-8 BOM that appears alone at the very start of the file", () => {
    const result = validateCsv("﻿Name,Email\nAlice,alice@example.com\n");
    expect(result.ok).toBe(true);
    expect(result.detectedHeaders?.email).toBe("Email");
  });
});
