import { render } from "@react-email/render";
import type { ReactElement } from "react";

/**
 * Renders a React email element to HTML + a plain-text fallback in one pass.
 * Kept as a thin wrapper around @react-email/render (not the react-email
 * component library, which was mid-consolidation into a single package with
 * heavy dev-tooling deps — esbuild, socket.io, tailwindcss — pulled in at
 * runtime as of 2026-07). Our two templates are plain table-based JSX, so we
 * only need the renderer, not the component set.
 */
export async function renderEmail(element: ReactElement): Promise<{ html: string; text: string }> {
  const [html, text] = await Promise.all([render(element), render(element, { plainText: true })]);
  return { html, text };
}
