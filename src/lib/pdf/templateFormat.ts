/**
 * The only writer of a template R2 key (template/route.ts) always converts
 * uploads to PNG; the "jpg" branch only covers legacy .jpg-keyed rows from
 * before that conversion pipeline existed. Shared by every reader so the
 * inference rule lives in exactly one place.
 */
export function inferTemplateFormat(templateImageKey: string): "png" | "jpg" {
  return templateImageKey.toLowerCase().endsWith(".png") ? "png" : "jpg";
}

export function templateFormatToContentType(format: "png" | "jpg"): string {
  return format === "png" ? "image/png" : "image/jpeg";
}
