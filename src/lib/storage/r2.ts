import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { requireEnv } from "../env";
import type { ObjectStorage } from "./types";

/**
 * Cloudflare R2, via its S3-compatible API. Verified endpoint/region/path-style
 * requirements against https://developers.cloudflare.com/r2/api/s3/api/
 * (fetched 2026-07-26): endpoint https://<account_id>.r2.cloudflarestorage.com,
 * region "auto", forcePathStyle true (avoids 403s on some operations).
 *
 * Kept private on purpose — templates and certificates are served through our
 * own API routes, not a public bucket. See .env.example.
 */
let cached: ObjectStorage | undefined;

export function createR2Storage(): ObjectStorage {
  if (cached) return cached;

  const accountId = requireEnv("R2_ACCOUNT_ID");
  const accessKeyId = requireEnv("R2_ACCESS_KEY_ID");
  const secretAccessKey = requireEnv("R2_SECRET_ACCESS_KEY");
  const bucket = requireEnv("R2_BUCKET");

  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });

  cached = {
    async putObject(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
    },
    async getObject(key) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      if (!result.Body) throw new Error(`Object not found: ${key}`);
      return new Uint8Array(await result.Body.transformToByteArray());
    },
  };
  return cached;
}
