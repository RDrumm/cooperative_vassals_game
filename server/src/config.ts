/** Environment-only configuration, validated once at startup with every problem reported together. */

export interface Config {
  port: number;
  databaseUrl: string;
  buildVersion: string;
  /** Lower-cased name of the header a trusted proxy sets to the real client IP, or null to use the socket address. */
  clientIpHeader: string | null;
  qaEnabled: boolean;
  qaToken: string | null;
  /** Requests allowed per client IP per minute on the QA routes. */
  qaRateLimit: number;
  rateLimitEnabled: boolean;
  /** Requests allowed per client IP per minute. */
  rateLimitMax: number;
  /** Registrations allowed per client IP per hour. */
  registrationRateLimitPerHour: number;
  /** Most accounts the server will hold; registration closes at this number. */
  accountsCap: number;
  /** Authenticated reads (GET, HEAD) allowed per account per minute. */
  accountReadRateLimit: number;
  /** Authenticated writes (every other method) allowed per account per minute. */
  accountWriteRateLimit: number;
}

export type Env = Readonly<Record<string, string | undefined>>;

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/** A QA token shorter than this is refused at startup, and the QA routes are not registered for one. */
export const MIN_QA_TOKEN_LENGTH = 16;

const HEADER_NAME = /^[A-Za-z0-9-]+$/;

/** Parses a base-10 integer in [min, max]. Rejects "80abc", "1e3", decimals and signs. */
export function parseInteger(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

/** Parses exactly "true" or "false". */
export function parseBoolean(raw: string): boolean | null {
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return null;
}

function isPostgresUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (url.protocol === "postgres:" || url.protocol === "postgresql:") && url.hostname !== "";
  } catch {
    return false;
  }
}

/** Builds a Config from an environment map, or throws a ConfigError listing every problem. */
export function parseConfig(env: Env): Config {
  const problems: string[] = [];

  const get = (name: string): string | undefined => {
    const value = env[name];
    return value === undefined || value === "" ? undefined : value;
  };

  const numberSetting = (name: string, fallback: number, min: number, max: number): number => {
    const raw = get(name);
    if (raw === undefined) {
      return fallback;
    }
    const value = parseInteger(raw, min, max);
    if (value === null) {
      problems.push(`${name} must be a whole number from ${String(min)} to ${String(max)}`);
      return fallback;
    }
    return value;
  };

  const booleanSetting = (name: string, fallback: boolean): boolean => {
    const raw = get(name);
    if (raw === undefined) {
      return fallback;
    }
    const value = parseBoolean(raw);
    if (value === null) {
      problems.push(`${name} must be "true" or "false"`);
      return fallback;
    }
    return value;
  };

  const port = numberSetting("PORT", 3000, 1, 65535);

  const databaseUrl = get("DATABASE_URL") ?? "";
  if (databaseUrl === "") {
    problems.push("DATABASE_URL is required");
  } else if (!isPostgresUrl(databaseUrl)) {
    problems.push("DATABASE_URL must be a postgres:// or postgresql:// URL with a host");
  }

  const buildVersion = get("BUILD_VERSION") ?? "dev";
  if (!/^[A-Za-z0-9._+-]{1,64}$/.test(buildVersion)) {
    problems.push("BUILD_VERSION may only contain letters, digits and . _ + - (1 to 64 characters)");
  }

  let clientIpHeader: string | null = null;
  const headerRaw = get("CLIENT_IP_HEADER");
  if (headerRaw !== undefined) {
    if (HEADER_NAME.test(headerRaw)) {
      clientIpHeader = headerRaw.toLowerCase();
    } else {
      problems.push("CLIENT_IP_HEADER must be a header name (letters, digits and hyphens)");
    }
  }

  const qaEnabled = booleanSetting("QA_ENABLED", false);
  const trimmedToken = get("QA_TOKEN")?.trim();
  const qaToken = trimmedToken === undefined || trimmedToken === "" ? null : trimmedToken;
  if (qaEnabled) {
    if (qaToken === null) {
      problems.push("QA_TOKEN is required when QA_ENABLED is true");
    } else if (/\s/.test(qaToken)) {
      problems.push("QA_TOKEN must not contain whitespace");
    } else if (qaToken.length < MIN_QA_TOKEN_LENGTH) {
      problems.push(`QA_TOKEN must be at least ${String(MIN_QA_TOKEN_LENGTH)} characters`);
    }
  }
  const qaRateLimit = numberSetting("QA_RATE_LIMIT", 60, 1, 1_000_000);

  const rateLimitEnabled = booleanSetting("RATE_LIMIT_ENABLED", true);
  const rateLimitMax = numberSetting("RATE_LIMIT_MAX", 120, 1, 1_000_000);
  const registrationRateLimitPerHour = numberSetting("REGISTRATION_RATE_LIMIT_PER_HOUR", 10, 1, 1_000_000);
  const accountsCap = numberSetting("ACCOUNTS_CAP", 10_000, 1, 100_000_000);
  const accountReadRateLimit = numberSetting("ACCOUNT_READ_RATE_LIMIT", 120, 1, 1_000_000);
  const accountWriteRateLimit = numberSetting("ACCOUNT_WRITE_RATE_LIMIT", 60, 1, 1_000_000);

  if (problems.length > 0) {
    throw new ConfigError(problems);
  }

  return {
    port,
    databaseUrl,
    buildVersion,
    clientIpHeader,
    qaEnabled,
    qaToken,
    qaRateLimit,
    rateLimitEnabled,
    rateLimitMax,
    registrationRateLimitPerHour,
    accountsCap,
    accountReadRateLimit,
    accountWriteRateLimit,
  };
}
