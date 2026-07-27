import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ObjectStorage } from "./types";

/** Local-dev storage: writes to disk instead of R2. Never select in production. */
export function createLocalStorage(baseDir = join(process.cwd(), ".local", "storage")): ObjectStorage {
  return {
    async putObject(key, body) {
      const path = join(baseDir, key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    },
    async getObject(key) {
      return readFile(join(baseDir, key));
    },
  };
}
