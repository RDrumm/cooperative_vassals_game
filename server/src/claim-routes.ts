/**
 * `POST /claims`: take over a frozen seat with an invite code (#302). The one game route an account can use without a
 * seat in the game, so besides the usual limits it counts failed codes, per account and per client address.
 */
import type { FastifyInstance } from "fastify";
import type { Config } from "./config.ts";
import { AppError } from "./errors.ts";
import { FailureLimiter } from "./failure-limiter.ts";
import { clientIpOf } from "./logging.ts";
import { claimSeat, INVITE_NOT_FOUND } from "./world/claim.ts";
import type { ClaimReply } from "./world/claim.ts";
import type { WorldDeps } from "./world/settle.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_MS = 3_600_000;

/** Registers the claim route; call inside the authenticated scope so `request.account` is set. */
export function registerClaimRoutes(scope: FastifyInstance, world: WorldDeps, config: Config): void {
  const failures = new FailureLimiter(config.claimFailureLimitPerHour, HOUR_MS);

  scope.post("/claims", async (request, reply): Promise<ClaimReply> => {
    const account = request.account;
    if (account === undefined) {
      throw new AppError(401, "unauthorized", "Authentication is required.");
    }
    const input: unknown = request.body;
    const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    const { code, idempotencyKey } = fields;
    if (typeof idempotencyKey !== "string" || !UUID.test(idempotencyKey)) {
      throw new AppError(400, "bad_request", "code (text) and idempotencyKey (a UUID) are required.");
    }
    const inviteKey = world.inviteKey ?? null;
    if (inviteKey === null) {
      throw new AppError(503, "invites_unavailable", "Invite codes are not set up on this server.");
    }
    let release: (() => void) | null = null;
    if (config.rateLimitEnabled) {
      // The slot is taken before the code is looked at, so many requests at once cannot all slip in under the cap.
      release = failures.take(
        [`account:${account.id}`, `ip:${clientIpOf(request, config.clientIpHeader)}`],
        world.wall.nowMs(),
      );
      if (release === null) {
        throw new AppError(429, "rate_limited", "Too many wrong invite codes. Try again later.");
      }
    }
    let failed = false;
    try {
      void reply.header("cache-control", "no-store");
      return await claimSeat(world, inviteKey, { accountId: account.id, code, idempotencyKey });
    } catch (error) {
      failed = error instanceof AppError && error.code === INVITE_NOT_FOUND;
      throw error;
    } finally {
      if (!failed) {
        release?.();
      }
    }
  });
}
