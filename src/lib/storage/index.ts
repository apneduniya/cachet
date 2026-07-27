import { createLocalStorage } from "./local";
import { createR2Storage } from "./r2";
import type { ObjectStorage } from "./types";

export type { ObjectStorage } from "./types";

let cached: ObjectStorage | undefined;

/** Same selection pattern as lib/mail: STORAGE_PROVIDER=local outside production, r2 in it. */
export function getObjectStorage(env: NodeJS.ProcessEnv = process.env): ObjectStorage {
  if (cached) return cached;
  const selected = env.STORAGE_PROVIDER ?? (env.NODE_ENV === "production" ? "r2" : "local");
  cached = selected === "local" ? createLocalStorage() : createR2Storage();
  return cached;
}
