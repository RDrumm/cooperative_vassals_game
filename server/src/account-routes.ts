/** `POST /accounts`: the one unauthenticated way to get a device secret. */
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { createAccount, MAX_NAME_LENGTH, validateDisplayName } from "./accounts.ts";
import type { Config } from "./config.ts";
import { AppError } from "./errors.ts";

export interface RegisterBody {
  account_id: string;
  token: string;
}

export function registerAccountRoutes(app: FastifyInstance, config: Config, pool: pg.Pool): void {
  app.post(
    "/accounts",
    {
      config: {
        rateLimit: { max: config.registrationRateLimitPerHour, timeWindow: "1 hour" },
      },
    },
    async (request, reply): Promise<RegisterBody> => {
      const body = request.body;
      const raw = typeof body === "object" && body !== null && "name" in body ? body.name : undefined;
      const name = validateDisplayName(raw);
      if (name === null) {
        throw new AppError(
          400,
          "invalid_name",
          `The name must be 1 to ${String(MAX_NAME_LENGTH)} characters with no control characters.`,
        );
      }
      const created = await createAccount(pool, name, config.accountsCap);
      if (created === null) {
        throw new AppError(503, "registration_closed", "No new accounts are being accepted right now.");
      }
      void reply.code(201).header("cache-control", "no-store");
      return { account_id: created.accountId, token: created.token };
    },
  );
}
