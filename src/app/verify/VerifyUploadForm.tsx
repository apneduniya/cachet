"use client";

import { useRef, useState } from "react";

interface VerifyUploadRecord {
  participantName: string;
  eventName: string;
  organizationName: string;
  issuedAt: string;
  revoked: boolean;
}

interface VerifyUploadResult {
  credential: {
    certId: string;
    eventName: string;
    organizationName: string;
    participantName: string;
    participantEmail: string;
    issuedAt: string;
  };
  match: "verified" | "mismatch" | "not_found";
  record?: VerifyUploadRecord;
  mismatchedFields?: string[];
}

async function parseJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return await res.json();
  } catch {
    throw new Error(`Server returned an unreadable response (status ${res.status}). Please try again.`);
  }
}

const FIELD_LABELS: Record<string, string> = {
  participantName: "Participant name",
  participantEmail: "Participant email",
  eventName: "Event name",
  organizationName: "Organization name",
};

export function VerifyUploadForm() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyUploadResult | null>(null);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setChecking(true);
    setError(null);
    setResult(null);
    try {
      const formData = new FormData();
      formData.append("pdf", file);
      const res = await fetch("/api/verify/upload", { method: "POST", body: formData });
      const body = (await parseJson(res)) as unknown as VerifyUploadResult & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Couldn't verify this file.");
      setResult(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't verify this file.");
    } finally {
      setChecking(false);
      // Reset so re-selecting the identical file path re-fires onChange --
      // otherwise a second attempt after a failure silently does nothing.
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div>
      <label className="flex flex-col gap-2">
        <span className="text-sm font-medium text-gray-700">Upload a certificate PDF</span>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf"
          disabled={checking}
          onChange={handleUpload}
          className="text-sm disabled:opacity-50"
        />
      </label>
      {checking && <p className="mt-3 text-sm text-gray-500">Checking…</p>}
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {result && (
        <div className="mt-4">
          {result.match === "not_found" ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-4">
              <p className="font-medium text-red-800">No matching record found</p>
              <p className="mt-1 text-sm text-red-700">
                This certificate&rsquo;s embedded data doesn&rsquo;t match any record in our system — the event may
                have been removed, or this file wasn&rsquo;t issued by us. The data embedded in the file is shown
                below as-is.
              </p>
            </div>
          ) : result.record?.revoked ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-4">
              <p className="font-medium text-amber-800">Revoked</p>
              <p className="mt-1 text-sm text-amber-700">
                This certificate was issued but has since been revoked by the issuer.
              </p>
            </div>
          ) : result.match === "mismatch" ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-4">
              <p className="font-medium text-amber-800">Some details differ from our records</p>
              <p className="mt-1 text-sm text-amber-700">
                This may mean the record was updated after this certificate was issued, or that the file was
                altered. Compare the values below.
              </p>
            </div>
          ) : (
            <div className="rounded-md border border-green-200 bg-green-50 p-4">
              <p className="font-medium text-green-800">Matches our records</p>
            </div>
          )}

          <dl className="mt-4 flex flex-col gap-2 text-sm text-gray-700">
            <div>
              <dt className="font-medium">Issued to</dt>
              <dd>{result.record?.participantName ?? result.credential.participantName}</dd>
            </div>
            <div>
              <dt className="font-medium">For</dt>
              <dd>{result.record?.eventName ?? result.credential.eventName}</dd>
            </div>
            <div>
              <dt className="font-medium">Issued by</dt>
              <dd>{result.record?.organizationName ?? result.credential.organizationName}</dd>
            </div>
            <div>
              <dt className="font-medium">Issued on</dt>
              <dd>{new Date(result.record?.issuedAt ?? result.credential.issuedAt).toDateString()}</dd>
            </div>
            <div>
              <dt className="font-medium">Certificate ID</dt>
              <dd className="font-mono text-xs">{result.credential.certId}</dd>
            </div>
          </dl>

          {result.match === "mismatch" && result.mismatchedFields && (
            <div className="mt-3 rounded-md bg-gray-50 p-3 text-xs text-gray-600">
              <p className="font-medium text-gray-700">As embedded in this file:</p>
              <ul className="mt-1 list-disc pl-4">
                {result.mismatchedFields.map((f) => (
                  <li key={f}>
                    {FIELD_LABELS[f] ?? f}: {String(result.credential[f as keyof typeof result.credential])}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
