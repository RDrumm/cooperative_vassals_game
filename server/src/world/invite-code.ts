/**
 * The invite code itself (#302): how it is made, typed, encrypted and looked up. No database here.
 *
 * A code is 8 characters from an alphabet of 32 without look-alikes (no 0, 1, I or O), so 40 bits, shown as
 * `XXXX-XXXX` and typed in any case, with or without the hyphen or spaces. It is stored twice, never in plain text:
 * encrypted with AES-256-GCM, so the host can read it again, and as an HMAC, so a claim can find its game. Both keys
 * are derived from the server's key (`INVITE_CODE_KEY`), so a copy of the database alone yields no code.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt } from "node:crypto";

export const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_LENGTH = 8;
/** The server key's size in bytes. */
export const INVITE_KEY_BYTES = 32;
/** Longer than any way of typing a code; anything past it is not looked at. */
const MAX_TYPED_LENGTH = 32;

const IV_BYTES = 12;
const TAG_BYTES = 16;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${String(CODE_LENGTH)}}$`);

/** A fresh random code. It comes from the system's random source, not the game's seeded Rng: it is a secret. */
export function generateCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET.charAt(randomInt(CODE_ALPHABET.length));
  }
  return code;
}

/** The code as the host reads it. */
export function formatCode(code: string): string {
  return `${code.slice(0, CODE_LENGTH / 2)}-${code.slice(CODE_LENGTH / 2)}`;
}

/** What was typed as a bare upper-case code, or null when it cannot be one. */
export function normalizeCode(typed: unknown): string | null {
  if (typeof typed !== "string" || typed.length > MAX_TYPED_LENGTH) {
    return null;
  }
  const code = typed.replace(/[\s-]/g, "").toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}

function subkey(key: Buffer, purpose: "lookup" | "encryption"): Buffer {
  return createHmac("sha256", key).update(`invite-code-${purpose}`).digest();
}

export function hashCode(key: Buffer, code: string): Buffer {
  return createHmac("sha256", subkey(key, "lookup")).update(code).digest();
}

/** `iv || tag || ciphertext`, bound to the game so it cannot be moved to another game's row. */
export function encryptCode(key: Buffer, gameId: string, code: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", subkey(key, "encryption"), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(gameId));
  const body = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** The code, or null when this key and game did not encrypt it (the server key changed, or the row was edited). */
export function decryptCode(key: Buffer, gameId: string, stored: Buffer): string | null {
  try {
    const decipher = createDecipheriv("aes-256-gcm", subkey(key, "encryption"), stored.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(gameId));
    decipher.setAuthTag(stored.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(stored.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
