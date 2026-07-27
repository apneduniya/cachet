"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { pdfFontSizeToDom, pdfToDom } from "../../../../../lib/pdf/coordinates";
import { FONT_CHOICES, type FontChoice } from "../../../../../lib/pdf/fonts";
import { ptToPx } from "../../../../../lib/pdf/imageDimensions";
import type { StoredField } from "./page";

interface Props {
  eventId: string;
  templateImageKey: string | null;
  templatePageWidthPt: number | null;
  templatePageHeightPt: number | null;
  templateFields: StoredField[];
  dryRunApproved: boolean;
}

interface DomField {
  key: string;
  xPx: number;
  yPx: number;
  fontSizePx: number;
  font: FontChoice;
}

/**
 * Parses a fetch response as JSON, throwing a readable error instead of an
 * unhandled SyntaxError when the body isn't valid JSON (a proxy error page,
 * a gateway timeout, an unexpected 500) -- every call site below wraps its
 * own logic in try/catch/finally so a bad response always surfaces a message
 * and always resets its loading state, instead of leaving a control stuck.
 */
async function parseJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
  }
}

// Fixed display width, not CSS `max-width: 100%`. A percentage-based size
// depends on viewport/layout and can silently disagree with the coordinate
// space used for click-to-place and the saved field position -- Tailwind's
// preflight `img { max-width: 100%; height: auto }` was doing exactly that
// (a 1000px-wide template rendered at ~734px here), so clicks and the saved
// field landed in the wrong place relative to what was actually visible.
// Setting an explicit inline size makes the "canvas" the code assumes and
// the canvas the browser actually renders the same value, unconditionally.
const MAX_DISPLAY_WIDTH_PX = 700;

function computeDisplaySize(naturalWidthPx: number, naturalHeightPx: number) {
  if (naturalWidthPx <= MAX_DISPLAY_WIDTH_PX) return { widthPx: naturalWidthPx, heightPx: naturalHeightPx };
  const scale = MAX_DISPLAY_WIDTH_PX / naturalWidthPx;
  return { widthPx: MAX_DISPLAY_WIDTH_PX, heightPx: naturalHeightPx * scale };
}

export function EventWorkspace({ eventId, templateImageKey, templatePageWidthPt, templatePageHeightPt, templateFields, dryRunApproved }: Props) {
  const router = useRouter();
  const [hasTemplate, setHasTemplate] = useState(!!templateImageKey);
  const [imgVersion, setImgVersion] = useState(0);
  const [naturalSize, setNaturalSize] = useState<{ widthPx: number; heightPx: number } | null>(
    templatePageWidthPt && templatePageHeightPt
      ? { widthPx: ptToPx(templatePageWidthPt), heightPx: ptToPx(templatePageHeightPt) }
      : null
  );
  const displaySize = naturalSize ? computeDisplaySize(naturalSize.widthPx, naturalSize.heightPx) : null;

  const initialField: DomField =
    templateFields[0] && displaySize && templatePageWidthPt && templatePageHeightPt
      ? (() => {
          const page = { widthPt: templatePageWidthPt, heightPt: templatePageHeightPt };
          const dom = pdfToDom({ x: templateFields[0].xPt, y: templateFields[0].yPt }, displaySize, page);
          return {
            key: templateFields[0].key,
            xPx: dom.x,
            yPx: dom.y,
            fontSizePx: pdfFontSizeToDom(templateFields[0].fontSizePt, displaySize, page),
            font: (templateFields[0].font as FontChoice) ?? "Helvetica",
          };
        })()
      : { key: "name", xPx: 100, yPx: 100, fontSizePx: 32, font: "Helvetica" };

  const [field, setField] = useState<DomField>(initialField);
  const [fieldsSaved, setFieldsSaved] = useState(templateFields.length > 0);
  const [uploadingTemplate, setUploadingTemplate] = useState(false);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [savingFields, setSavingFields] = useState(false);
  const [fieldsError, setFieldsError] = useState<string | null>(null);

  async function handleTemplateUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setUploadingTemplate(true);
    setTemplateError(null);
    try {
      const formData = new FormData();
      formData.append("image", file);
      const res = await fetch(`/api/events/${eventId}/template`, { method: "POST", body: formData });
      const body = (await parseJson(res)) as { widthPx: number; heightPx: number; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Upload failed");
      setHasTemplate(true);
      setNaturalSize({ widthPx: body.widthPx, heightPx: body.heightPx });
      setImgVersion((v) => v + 1);
      setFieldsSaved(false);
      // A new template invalidates any prior dry-run approval server-side
      // (see template/route.ts) -- refresh so the Generate button reflects
      // that immediately instead of waiting for a stale prop.
      router.refresh();
    } catch (err) {
      setTemplateError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingTemplate(false);
      // Reset on both success and failure -- selecting the same file path
      // again (e.g. re-uploading the identical image, or retrying after a
      // fix) doesn't fire a new `change` event otherwise, since the input's
      // value string is unchanged from the browser's point of view.
      input.value = "";
    }
  }

  function handleImageClick(e: React.MouseEvent<HTMLImageElement>) {
    const target = e.currentTarget;
    const rect = target.getBoundingClientRect();
    // rect matches displaySize exactly -- the <img> is given that exact
    // inline width/height below, so this is never subject to CSS scaling.
    setField((f) => ({ ...f, xPx: e.clientX - rect.left, yPx: e.clientY - rect.top }));
  }

  async function handleSaveFields() {
    if (!displaySize) return;
    setSavingFields(true);
    setFieldsError(null);
    try {
      const res = await fetch(`/api/events/${eventId}/fields`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fields: [field], canvas: displaySize }),
      });
      const body = (await parseJson(res)) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Failed to save fields");
      setFieldsSaved(true);
      // A changed field position invalidates any prior dry-run approval
      // server-side (see fields/route.ts) -- same reasoning as the template
      // upload above.
      router.refresh();
    } catch (err) {
      setFieldsError(err instanceof Error ? err.message : "Failed to save fields");
    } finally {
      setSavingFields(false);
    }
  }

  return (
    <div className="mt-6 flex flex-col gap-10">
      <section>
        <h2 className="text-lg font-medium">1. Certificate template</h2>
        <p className="mt-1 text-sm text-gray-500">
          Upload any image (PNG, JPEG, WebP, GIF, AVIF, TIFF, SVG — not HEIC/HEIF iPhone photos). Click on it to place
          the participant name.
        </p>
        <input
          type="file"
          accept="image/*,.svg"
          onChange={handleTemplateUpload}
          disabled={uploadingTemplate}
          className="mt-3 text-sm"
        />
        {templateError && <p className="mt-2 text-sm text-red-600">{templateError}</p>}

        {hasTemplate && displaySize && (
          <div className="mt-4">
            <div className="relative inline-block overflow-auto border border-gray-200" style={{ maxWidth: "100%" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={imgVersion}
                src={`/api/events/${eventId}/template-image?v=${imgVersion}`}
                alt="Certificate template"
                onClick={handleImageClick}
                className="block cursor-crosshair"
                style={{ width: displaySize.widthPx, height: displaySize.heightPx }}
              />
              <div
                className="pointer-events-none absolute rounded bg-blue-500/20 px-1 text-xs font-medium text-blue-700 outline outline-blue-500"
                style={{ left: field.xPx, top: field.yPx - 10 }}
              >
                {field.key}
              </div>
            </div>

            <div className="mt-3 flex items-center gap-3">
              <label className="text-sm">
                Font
                <select
                  value={field.font}
                  onChange={(e) => setField((f) => ({ ...f, font: e.target.value as FontChoice }))}
                  className="ml-2 rounded border border-gray-300 px-2 py-1 text-sm"
                >
                  {FONT_CHOICES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                Size
                <input
                  type="number"
                  value={Math.round(field.fontSizePx)}
                  onChange={(e) => setField((f) => ({ ...f, fontSizePx: Number(e.target.value) }))}
                  className="ml-2 w-16 rounded border border-gray-300 px-2 py-1 text-sm"
                />
              </label>
              <button
                onClick={handleSaveFields}
                disabled={savingFields}
                className="rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {savingFields ? "Saving…" : "Save field position"}
              </button>
              {fieldsSaved && !savingFields && !fieldsError && <span className="text-sm text-green-600">Saved</span>}
            </div>
            {fieldsError && <p className="mt-2 text-sm text-red-600">{fieldsError}</p>}
          </div>
        )}
      </section>

      <CsvSection eventId={eventId} />
      <DryRunSection eventId={eventId} hasTemplate={hasTemplate && fieldsSaved} dryRunApproved={dryRunApproved} />
      <GenerateSection eventId={eventId} dryRunApproved={dryRunApproved} />
      <DashboardSection eventId={eventId} />
    </div>
  );
}

interface CsvUploadResult {
  ok: boolean;
  totalRows?: number;
  issues?: { row: number; code: string; message: string }[];
  excludedCount?: number;
  inserted?: number;
  updated?: number;
  totalParticipants?: number;
  fatalError?: string;
  error?: string;
}

function CsvSection({ eventId }: { eventId: string }) {
  const router = useRouter();
  const [result, setResult] = useState<CsvUploadResult | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    setResult(null);
    try {
      const formData = new FormData();
      formData.append("csv", file);
      const res = await fetch(`/api/events/${eventId}/participants`, { method: "POST", body: formData });
      const body = (await parseJson(res)) as unknown as CsvUploadResult;
      setResult(body);
      if (res.ok) {
        // Any CSV change invalidates a prior dry-run approval server-side
        // (see participants/route.ts) -- refresh so Generate reflects that.
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      // Reset on both success and failure -- see handleTemplateUpload for why.
      input.value = "";
    }
  }

  return (
    <section>
      <h2 className="text-lg font-medium">2. Participants</h2>
      <p className="mt-1 text-sm text-gray-500">Upload a CSV with Name and Email columns.</p>
      <input type="file" accept=".csv,text/csv" onChange={handleUpload} disabled={uploading} className="mt-3 text-sm" />
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {result && !result.ok && (
        <p className="mt-3 text-sm text-red-600">{result.error ?? result.fatalError ?? "The CSV couldn't be read."}</p>
      )}
      {result && result.ok && (
        <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm">
          <p>
            {result.totalParticipants} participant(s) total ({result.inserted} added, {result.updated} updated from
            this upload{result.excludedCount ? `, ${result.excludedCount} row(s) excluded` : ""}).
          </p>
          {result.issues && result.issues.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-amber-800">
              {result.issues.map((issue, i) => (
                <li key={i}>
                  Row {issue.row}: {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function DryRunSection({
  eventId,
  hasTemplate,
  dryRunApproved,
}: {
  eventId: string;
  hasTemplate: boolean;
  dryRunApproved: boolean;
}) {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [previews, setPreviews] = useState<{ previewId: string; participantName: string }[] | null>(null);
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);

  async function runDryRun() {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(`/api/events/${eventId}/dry-run`, { method: "POST" });
      const body = (await parseJson(res)) as {
        previews?: { previewId: string; participantName: string }[];
        skipped?: { name: string; reason: string }[];
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? "Dry run failed");
      setPreviews(body.previews ?? []);
      setSkipped(body.skipped ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Dry run failed");
    } finally {
      setRunning(false);
    }
  }

  async function approve() {
    setApproving(true);
    setError(null);
    try {
      const res = await fetch(`/api/events/${eventId}/approve-dry-run`, { method: "POST" });
      const body = (await parseJson(res)) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Approval failed");
      // dryRunApproved is a prop threaded down from the server component
      // (page.tsx), not local state -- so this button can never show a
      // stale "Approved" label after a later template/fields/CSV change
      // invalidates it elsewhere on this same page. router.refresh() re-runs
      // the server component and flows the fresh value back down, without
      // losing this page's other client state.
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Approval failed");
    } finally {
      setApproving(false);
    }
  }

  return (
    <section>
      <h2 className="text-lg font-medium">3. Dry run</h2>
      <p className="mt-1 text-sm text-gray-500">
        Generates up to 3 sample certificates and emails you the review links. Nothing is sent to real participants
        until you approve.
      </p>
      <button
        onClick={runDryRun}
        disabled={!hasTemplate || running}
        className="mt-3 rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
      >
        {running ? "Generating…" : "Run dry run"}
      </button>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {skipped.length > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p className="font-medium">{skipped.length} participant(s) couldn&rsquo;t be used for a preview and were skipped:</p>
          <ul className="mt-1 list-disc pl-5">
            {skipped.map((s, i) => (
              <li key={i}>
                {s.name} — {s.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {previews && (
        <div className="mt-3">
          <ul className="text-sm">
            {previews.map((p) => (
              <li key={p.previewId}>
                <a href={`/api/previews/${eventId}/${p.previewId}`} target="_blank" rel="noopener noreferrer" className="text-gray-900 underline">
                  {p.participantName}
                </a>
              </li>
            ))}
          </ul>
          <button
            onClick={approve}
            disabled={dryRunApproved || approving}
            className="mt-3 rounded-md bg-green-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {dryRunApproved ? "Approved" : approving ? "Approving…" : "Approve — I've reviewed these"}
          </button>
        </div>
      )}
    </section>
  );
}

interface GenerateBatchResponse {
  // generated/remaining/limit are only guaranteed on a successful (2xx) response.
  generated?: number;
  remaining?: number;
  limit?: number;
  overflowWarnings?: { participantId: string; field: string; usedSizePt: number; stillOverflowing: boolean }[];
  skipped?: { participantId: string; name: string; reason: string }[];
  error?: string;
  code?: string;
}

function GenerateSection({ eventId, dryRunApproved }: { eventId: string; dryRunApproved: boolean }) {
  const [status, setStatus] = useState<"idle" | "running" | "done">("idle");
  const [totalGenerated, setTotalGenerated] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<{ participantId: string; name: string; reason: string }[]>([]);
  const [overflowWarnings, setOverflowWarnings] = useState<
    { participantId: string; field: string; usedSizePt: number; stillOverflowing: boolean }[]
  >([]);

  async function runGenerate() {
    setStatus("running");
    setError(null);
    setSkipped([]);
    setOverflowWarnings([]);
    let generated = 0;
    let iterations = 0;
    let maxIterations = Infinity;
    try {
      for (;;) {
        const res = await fetch(`/api/events/${eventId}/generate`, { method: "POST" });
        const body = (await parseJson(res)) as GenerateBatchResponse;
        if (!res.ok) {
          if (body.code === "DRY_RUN_NOT_APPROVED") {
            setError(
              `Template, fields, or participants changed mid-run. ${generated} certificate(s) were generated with ` +
                `the previously-approved layout; ${body.remaining ?? "some"} participant(s) remain. Re-run dry run ` +
                `and approve to continue.`
            );
          } else {
            setError(body.error ?? "Generation failed");
          }
          return;
        }

        const batchGenerated = body.generated ?? 0;
        const remaining = body.remaining ?? 0;
        const limit = body.limit ?? 1;

        iterations++;
        if (maxIterations === Infinity) {
          // Derived from the actual chunk size the server reports (`limit`)
          // and the total actionable count on the first call, not a fixed
          // magic number -- this is a circuit breaker against a genuine bug
          // causing no progress, not the normal stopping condition (that's
          // `remaining === 0` below).
          const initialTotal = remaining + batchGenerated;
          maxIterations = Math.ceil(initialTotal / Math.max(limit, 1)) + 3;
        }

        generated += batchGenerated;
        setTotalGenerated(generated);
        if (body.skipped?.length) setSkipped((prev) => [...prev, ...body.skipped!]);
        if (body.overflowWarnings?.length) setOverflowWarnings((prev) => [...prev, ...body.overflowWarnings!]);

        if (remaining === 0) {
          setStatus("done");
          return;
        }
        if (iterations >= maxIterations) {
          setError(
            `Stopped after ${iterations} attempt(s) with ${remaining} participant(s) still pending -- this may ` +
              `indicate a bug worth reporting rather than a normal stopping point.`
          );
          return;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Generation failed");
    } finally {
      // Only resets to idle if still "running" -- a clean finish already set
      // "done" above, and that shouldn't be clobbered back to idle here.
      setStatus((s) => (s === "running" ? "idle" : s));
    }
  }

  const stillOverflowing = overflowWarnings.filter((w) => w.stillOverflowing);
  const shrunkOnly = overflowWarnings.filter((w) => !w.stillOverflowing);

  return (
    <section>
      <h2 className="text-lg font-medium">4. Generate &amp; queue for delivery</h2>
      <p className="mt-1 text-sm text-gray-500">
        Requires an approved dry run. Certificates are generated and queued; a separate worker sends the emails
        (respecting the provider&rsquo;s daily quota).
      </p>
      <button
        onClick={runGenerate}
        disabled={!dryRunApproved || status === "running"}
        className="mt-3 rounded-md bg-gray-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
      >
        {status === "running" ? `Generating… (${totalGenerated} so far)` : "Generate certificates"}
      </button>
      {status === "done" && <p className="mt-2 text-sm text-green-600">Done — {totalGenerated} certificates generated and queued.</p>}
      {skipped.length > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p className="font-medium">{skipped.length} participant(s) could not be generated and were skipped:</p>
          <ul className="mt-1 list-disc pl-5">
            {skipped.map((s) => (
              <li key={s.participantId}>
                {s.name} — {s.reason}
              </li>
            ))}
          </ul>
          <p className="mt-1">Fix the name (e.g. transliterate it) in the CSV and re-upload — this won&rsquo;t block the rest of the batch.</p>
        </div>
      )}
      {stillOverflowing.length > 0 && (
        <div className="mt-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <p className="font-medium">
            {stillOverflowing.length} certificate(s) have text that still doesn&rsquo;t fit even at the minimum font size — review these, they are likely visually broken:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {stillOverflowing.map((w, i) => (
              <li key={i}>
                Participant {w.participantId}, field &ldquo;{w.field}&rdquo; (shrunk to {w.usedSizePt.toFixed(1)}pt)
              </li>
            ))}
          </ul>
        </div>
      )}
      {shrunkOnly.length > 0 && (
        <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p className="font-medium">{shrunkOnly.length} certificate(s) had text shrunk to fit — worth a quick look:</p>
          <ul className="mt-1 list-disc pl-5">
            {shrunkOnly.map((w, i) => (
              <li key={i}>
                Participant {w.participantId}, field &ldquo;{w.field}&rdquo; (shrunk to {w.usedSizePt.toFixed(1)}pt)
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </section>
  );
}

function DashboardSection({ eventId }: { eventId: string }) {
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [skipped, setSkipped] = useState<{ participantId: string; name: string; reason: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    setError(null);
    try {
      const res = await fetch(`/api/events/${eventId}/deliveries`);
      const body = (await parseJson(res)) as {
        counts?: Record<string, number>;
        skipped?: { participantId: string; name: string; reason: string }[];
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? "Failed to load delivery status");
      setCounts(body.counts ?? {});
      setSkipped(body.skipped ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load delivery status");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section>
      <h2 className="text-lg font-medium">5. Delivery status</h2>
      <button
        onClick={refresh}
        disabled={refreshing}
        className="mt-3 rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50"
      >
        {refreshing ? "Refreshing…" : "Refresh"}
      </button>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {counts && (
        <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
          {Object.entries(counts).map(([status, count]) => (
            <div key={status} className="rounded-md border border-gray-200 p-3">
              <dt className="text-gray-500">{status}</dt>
              <dd className="text-lg font-semibold">{count}</dd>
            </div>
          ))}
        </dl>
      )}
      {skipped && skipped.length > 0 && (
        <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          <p className="font-medium">{skipped.length} participant(s) have never been generated (persists across reloads):</p>
          <ul className="mt-1 list-disc pl-5">
            {skipped.map((s) => (
              <li key={s.participantId}>
                {s.name} — {s.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
