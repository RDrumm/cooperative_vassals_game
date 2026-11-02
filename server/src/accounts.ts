/** Accounts: name rules, token generation and hashing, and the capped insert. The raw token never leaves this module's caller. */
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";

export const MAX_NAME_LENGTH = 24;

/** 32 random bytes as base64url: 43 characters, no padding. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Arbitrary constant so concurrent registrations take turns while the cap is checked. */
const REGISTRATION_LOCK_KEY = 7_424_002;

const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}]/u;

export interface Account {
  id: string;
  displayName: string;
}

export interface NewAccount {
  accountId: string;
  token: string;
}

/** Returns the trimmed name, or null when it is not a string of 1 to 24 characters without control characters. */
export function validateDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const name = raw.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_NAME_LENGTH || CONTROL_CHARACTERS.test(name)) {
    return null;
  }
  return name;
}

export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/**
 * Creates an account unless the cap is reached, in which case it returns null. The count and the insert run under
 * one advisory lock so concurrent registrations cannot overshoot the cap.
 */
export async function createAccount(pool: pg.Pool, name: string, cap: number): Promise<NewAccount | null> {
  const token = generateToken();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [REGISTRATION_LOCK_KEY]);
    const count = await client.query<{ count: string }>("SELECT count(*) AS count FROM accounts");
    if (Number(count.rows[0]?.count ?? 0) >= cap) {
      await client.query("ROLLBACK");
      return null;
    }
    const inserted = await client.query<{ id: string }>(
      "INSERT INTO accounts (display_name, token_hash) VALUES ($1, $2) RETURNING id",
      [name, hashToken(token)],
    );
    await client.query("COMMIT");
    const id = inserted.rows[0]?.id;
    if (id === undefined) {
      throw new Error("account insert returned no row");
    }
    return { accountId: id, token };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Finds the account a token belongs to by its hash, or null for an unknown token. */
export async function findAccountByToken(pool: pg.Pool, token: string): Promise<Account | null> {
  const result = await pool.query<{ id: string; display_name: string }>(
    "SELECT id, display_name FROM accounts WHERE token_hash = $1",
    [hashToken(token)],
  );
  const row = result.rows[0];
  return row === undefined ? null : { id: row.id, displayName: row.display_name };
}
