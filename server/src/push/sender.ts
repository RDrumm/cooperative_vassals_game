/**
 * Push senders. `PushSender` is the interface the dispatcher uses; tests use `FakePushSender` so nothing touches the
 * network, and production uses `FirebasePushSender` (FCM HTTP v1 with a service-account key kept outside the repo).
 * A device token is a secret: it is never put in a log line or an error message here.
 */
import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PushNotification } from "./notification.ts";

export interface PushSender {
  /** Delivers one notification to one device token. Rejects on any failure; callers log without the token. */
  send(token: string, notification: PushNotification): Promise<void>;
}

/** Records what it was asked to send; can be made to fail or stall. Used by tests only. */
export class FakePushSender implements PushSender {
  readonly sent: { token: string; notification: PushNotification }[] = [];
  /** When set, `send` rejects with this error (after recording the call). */
  failWith: Error | null = null;
  /** When set, `send` waits for this promise before finishing, to model a slow push service. */
  gate: Promise<void> | null = null;

  async send(token: string, notification: PushNotification): Promise<void> {
    this.sent.push({ token, notification });
    if (this.gate !== null) {
      await this.gate;
    }
    if (this.failWith !== null) {
      throw this.failWith;
    }
  }
}

/** Used when no Firebase key is configured: pushes are dropped, which keeps local runs working. */
export class NullPushSender implements PushSender {
  async send(): Promise<void> {
    // Intentionally nothing.
  }
}

export interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri: string;
}

export type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const REQUEST_TIMEOUT_MS = 5_000;

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Parses the service-account JSON, throwing a message that never repeats the key. */
export function parseServiceAccount(text: string): ServiceAccount {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("The Firebase service-account file is not valid JSON");
  }
  const fields = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const { client_email: email, private_key: key, project_id: project, token_uri: tokenUri } = fields;
  if (typeof email !== "string" || typeof key !== "string" || typeof project !== "string") {
    throw new Error("The Firebase service-account file needs client_email, private_key and project_id");
  }
  return {
    client_email: email,
    private_key: key,
    project_id: project,
    token_uri: typeof tokenUri === "string" ? tokenUri : "https://oauth2.googleapis.com/token",
  };
}

/** FCM HTTP v1 sender. Every network call has a timeout, so a slow push service cannot stall the caller for long. */
export class FirebasePushSender implements PushSender {
  private readonly account: ServiceAccount;
  private readonly fetchFn: FetchFn;
  private readonly nowMs: () => number;
  private cached: { value: string; expiresAt: number } | null = null;
  /** The token request currently running, shared by concurrent sends; cleared when it settles, success or failure. */
  private inFlight: Promise<string> | null = null;

  constructor(account: ServiceAccount, fetchFn: FetchFn = fetch, nowMs: () => number = Date.now) {
    this.account = account;
    this.fetchFn = fetchFn;
    this.nowMs = nowMs;
  }

  /** Loads the key from a file path. The file stays outside the repository. */
  static async fromFile(path: string): Promise<FirebasePushSender> {
    return new FirebasePushSender(parseServiceAccount(await readFile(path, "utf8")));
  }

  private async accessToken(): Promise<string> {
    const now = this.nowMs();
    if (this.cached !== null && this.cached.expiresAt - 60_000 > now) {
      return this.cached.value;
    }
    if (this.inFlight === null) {
      const request = this.fetchAccessToken(now).finally(() => {
        if (this.inFlight === request) {
          this.inFlight = null;
        }
      });
      this.inFlight = request;
    }
    return this.inFlight;
  }

  private async fetchAccessToken(now: number): Promise<string> {
    const issued = Math.floor(now / 1000);
    const claims = {
      iss: this.account.client_email,
      scope: SCOPE,
      aud: this.account.token_uri,
      iat: issued,
      exp: issued + 3600,
    };
    const unsigned = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(this.account.private_key);
    const grant = encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const response = await this.fetchFn(this.account.token_uri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `grant_type=${grant}&assertion=${unsigned}.${base64url(signature)}`,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Firebase token request failed with status ${String(response.status)}`);
    }
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") {
      throw new Error("Firebase token response had no access_token");
    }
    const lifetime = typeof body.expires_in === "number" ? body.expires_in : 3600;
    this.cached = { value: body.access_token, expiresAt: now + lifetime * 1000 };
    return body.access_token;
  }

  async send(token: string, notification: PushNotification): Promise<void> {
    const accessToken = await this.accessToken();
    const project = encodeURIComponent(this.account.project_id);
    const response = await this.fetchFn(`https://fcm.googleapis.com/v1/projects/${project}/messages:send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        message: {
          token,
          notification: { title: notification.title, body: notification.body },
          data: notification.data,
          android: { priority: "HIGH", notification: { channel_id: notification.channelId } },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      // Status only: the response body can echo the token.
      throw new Error(`FCM send failed with status ${String(response.status)}`);
    }
  }
}
