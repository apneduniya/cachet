import { StandardFonts } from "pdf-lib";

/**
 * v1 intentionally ships only pdf-lib's built-in standard fonts. They cover
 * Latin + Latin-1 Supplement well, which is all our CSV validation promises
 * to shape correctly (see lib/csv/validate.ts's NON_LATIN_NAME check).
 * Custom TTF embedding via @pdf-lib/fontkit is wired up in generate.ts
 * (registerFontkit is called unconditionally) so a real script-support
 * upgrade later is a data change, not a code change — but shipping an actual
 * Devanagari/Tamil/etc. font file is out of scope until HarfBuzz-quality
 * shaping exists (see pdf-lib issue tracked in docs/prior-art.md).
 */
export const FONT_CHOICES = [
  "Helvetica",
  "Helvetica-Bold",
  "Times-Roman",
  "Times-Bold",
  "Courier",
] as const;

export type FontChoice = (typeof FONT_CHOICES)[number];

export function isStandardFont(name: string): name is FontChoice {
  return (FONT_CHOICES as readonly string[]).includes(name);
}

/** FontChoice values are exactly the StandardFonts enum's string values — no translation needed, just a type-safe cast. */
export function toStandardFont(name: FontChoice): StandardFonts {
  return name as unknown as StandardFonts;
}
