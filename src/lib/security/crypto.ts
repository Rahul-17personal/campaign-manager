import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

function key() {
  const raw = Buffer.from(env.TOKEN_ENCRYPTION_KEY, "base64");
  if (raw.length === 32) return raw;
  if (Buffer.byteLength(env.TOKEN_ENCRYPTION_KEY, "utf8") === 32) {
    return Buffer.from(env.TOKEN_ENCRYPTION_KEY, "utf8");
  }
  throw new Error("TOKEN_ENCRYPTION_KEY must be 32 raw bytes or a base64-encoded 32-byte key.");
}

export function encryptSecret(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, encrypted].map((part) => part.toString("base64url")).join(".");
}

export function decryptSecret(value: string): string {
  const [iv, tag, encrypted] = value.split(".").map((part) => Buffer.from(part, "base64url"));
  if (!iv || !tag || !encrypted) throw new Error("Encrypted token payload is malformed.");
  const decipher = createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}