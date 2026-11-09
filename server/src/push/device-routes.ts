/** `POST /devices` and `DELETE /devices`: a signed-in account registers or removes its own push device token. */
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { AppError } from "../errors.ts";

/** FCM tokens are URL-safe text; this also keeps junk and control characters out of the table. */
const TOKEN = /^[A-Za-z0-9:_.-]{16,4096}$/;

/** Most devices one account may register; registering another drops the oldest. */
export const MAX_DEVICES_PER_ACCOUNT = 10;

function fieldsOf(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

function tokenFrom(body: unknown): string {
  const { token } = fieldsOf(body);
  if (typeof token !== "string" || !TOKEN.test(token)) {
    throw new AppError(400, "bad_request", "token (a device push token) is required.");
  }
  return token;
}

export function registerDeviceRoutes(scope: FastifyInstance, pool: pg.Pool): void {
  scope.post("/devices", async (request, reply): Promise<void> => {
    const account = request.account;
    if (account === undefined) {
      throw new AppError(401, "unauthorized", "Authentication is required.");
    }
    if (fieldsOf(request.body)["platform"] !== "android") {
      throw new AppError(400, "bad_request", 'platform must be "android".');
    }
    const token = tokenFrom(request.body);
    // A token is unique: registering one that another account holds moves it, because only the device itself knows it.
    await pool.query(
      `INSERT INTO device_tokens (token, account_id, platform) VALUES ($1, $2, 'android')
       ON CONFLICT (token) DO UPDATE SET account_id = EXCLUDED.account_id, created_at = now()`,
      [token, account.id],
    );
    await pool.query(
      `DELETE FROM device_tokens WHERE account_id = $1 AND token NOT IN (
         SELECT token FROM device_tokens WHERE account_id = $1 ORDER BY created_at DESC, token LIMIT $2
       )`,
      [account.id, MAX_DEVICES_PER_ACCOUNT],
    );
    void reply.code(204).header("cache-control", "no-store");
  });

  scope.delete("/devices", async (request, reply): Promise<void> => {
    const account = request.account;
    if (account === undefined) {
      throw new AppError(401, "unauthorized", "Authentication is required.");
    }
    const token = tokenFrom(request.body);
    // Only the caller's own token; the same 204 whether or not it existed, so nothing about other accounts leaks.
    await pool.query("DELETE FROM device_tokens WHERE token = $1 AND account_id = $2", [token, account.id]);
    void reply.code(204).header("cache-control", "no-store");
  });
}
