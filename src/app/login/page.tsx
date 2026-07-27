import { LoginForm } from "./LoginForm";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next } = await searchParams;

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-4">
      <div>
        <h1 className="text-2xl font-semibold">Sign in to Cachet</h1>
        <p className="mt-1 text-sm text-gray-500">We&rsquo;ll email you a one-time sign-in link.</p>
      </div>
      {error && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error === "invalid_or_expired" ? "That link is invalid or has expired. Request a new one." : "Something went wrong. Try again."}
        </p>
      )}
      <LoginForm next={next} />
    </main>
  );
}
