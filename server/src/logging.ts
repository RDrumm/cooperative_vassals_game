/** Request logging: secrets redacted, real client IP, and the sanitized client version in the request line. */
import { isIP } from "node:net";
import type { Writable } from "node:stream";

export const MAX_CLIENT_VERSION_LENGTH = 32;

/** Minimal request shape the logging helpers need. */
export interface LoggedRequest {
  method: string;
  url: string;
  ip: string;
  headers: Readonly<Record<string, string | string[] | undefined>>;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The real client IP. With a configured header (set by a trusted proxy) its value is used when it is a valid
 * IP address; otherwise, or if the header is missing or malformed, the socket address is used.
 */
export function clientIpOf(request: Pick<LoggedRequest, "ip" | "headers">, header: string | null): string {
  if (header !== null) {
    const value = firstHeader(request.headers[header])?.trim();
    if (value !== undefined && isIP(value) !== 0) {
      return value;
    }
  }
  return request.ip;
}

/** Caps the `X-Client-Version` header and replaces anything outside a safe character set. */
export function sanitizeClientVersion(raw: string | string[] | undefined): string {
  const value = firstHeader(raw);
  if (value === undefined || value === "") {
    return "-";
  }
  return value.slice(0, MAX_CLIENT_VERSION_LENGTH).replace(/[^A-Za-z0-9._+-]/g, "_");
}

/** The request path without its query string, which could carry secrets. */
function pathOf(url: string): string {
  const query = url.indexOf("?");
  return query === -1 ? url : url.slice(0, query);
}

export interface LoggerSettings {
  clientIpHeader: string | null;
  stream?: Writable | undefined;
}

/** Pino options for Fastify. The request serializer never logs headers; redaction is a second guard. */
export function buildLoggerOptions(settings: LoggerSettings): Record<string, unknown> {
  const options: Record<string, unknown> = {
    level: "info",
    redact: {
      paths: [
        "headers.authorization",
        'headers["x-qa-token"]',
        "req.headers.authorization",
        'req.headers["x-qa-token"]',
      ],
      censor: "[Redacted]",
    },
    serializers: {
      // Tolerates partial objects: anything may be logged under `req`, and logging must never throw.
      req(request: Partial<LoggedRequest>): Record<string, string> {
        const headers = request.headers ?? {};
        return {
          method: request.method ?? "-",
          url: pathOf(request.url ?? "-"),
          clientIp: clientIpOf({ ip: request.ip ?? "-", headers }, settings.clientIpHeader),
          clientVersion: sanitizeClientVersion(headers["x-client-version"]),
        };
      },
    },
  };
  if (settings.stream !== undefined) {
    options["stream"] = settings.stream;
  }
  return options;
}
