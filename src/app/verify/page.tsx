import { VerifyUploadForm } from "./VerifyUploadForm";

export default function VerifyUploadPage() {
  return (
    <main className="mx-auto max-w-lg px-4 py-16">
      <h1 className="text-lg font-semibold text-gray-900">Verify a certificate</h1>
      <p className="mt-1 text-sm text-gray-500">
        Upload a certificate PDF to check the credential embedded in it against our records. If you already have a
        certificate ID, you can also look it up directly at <span className="font-mono">/verify/&lt;certificate id&gt;</span>.
      </p>
      <div className="mt-6">
        <VerifyUploadForm />
      </div>
    </main>
  );
}
