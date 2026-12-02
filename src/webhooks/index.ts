/**
 * Webhook signature verification.
 *
 * Deliveries follow the Standard Webhooks format: the `webhook-id`,
 * `webhook-timestamp` and `webhook-signature` headers carry an HMAC-SHA256
 * signature over `<id>.<timestamp>.<raw body>`. A verifier checks the
 * headers, the 5-minute replay window and the signature, accepting any of
 * the secrets it holds so secret rotation needs no downtime.
 *
 * Deliveries are at least once and unordered: deduplicate by the returned
 * id and order by the event's `seq`. See `specs/webhooks.md` in
 * meadowboard/server.
 *
 * Uses only Web Crypto, so it runs in Node, Deno, Bun, browsers and edge
 * runtimes.
 */

/** Every webhook signing secret starts with this prefix. */
export const SECRET_PREFIX = "whsec_";

/** Default replay window, in seconds, in either direction. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

export type WebhookErrorCode =
  | "missing_header"
  | "invalid_timestamp"
  | "timestamp_out_of_range"
  | "no_matching_signature";

/** Thrown when a delivery fails verification. Respond 401. */
export class WebhookVerificationError extends Error {
  constructor(readonly code: WebhookErrorCode) {
    super(`webhook verification failed: ${code}`);
    this.name = "WebhookVerificationError";
  }
}

/** A Fetch `Headers` object or a plain record such as Node's `req.headers`. */
export type WebhookHeaders =
  | Headers
  | Record<string, string | string[] | undefined>;

export interface WebhookVerifierOptions {
  /** Replay window in seconds. Defaults to 300. */
  toleranceSeconds?: number;
  /** Current time in milliseconds, for tests. Defaults to `Date.now`. */
  now?: () => number;
}

export interface WebhookVerifier {
  /**
   * Verifies a delivery's headers and raw body, exactly as received and
   * before any JSON parsing. Resolves to the webhook id to deduplicate by,
   * or rejects with a {@link WebhookVerificationError}.
   */
  verify(headers: WebhookHeaders, body: string | Uint8Array): Promise<string>;
}

const encoder = new TextEncoder();

/**
 * Creates a verifier that accepts signatures made with any of `secrets`:
 * the current secret, plus the previous one during a rotation's grace
 * period. Secrets are given as delivered (`whsec_` + base64); the bare
 * base64 form is accepted too.
 */
export function createWebhookVerifier(
  secrets: string | string[],
  options: WebhookVerifierOptions = {},
): WebhookVerifier {
  const list = typeof secrets === "string" ? [secrets] : secrets;
  if (list.length === 0) {
    throw new TypeError("at least one webhook secret is required");
  }
  const keyBytes = list.map((s, i) => {
    const bytes = decodeBase64(s.startsWith(SECRET_PREFIX) ? s.slice(SECRET_PREFIX.length) : s);
    if (!bytes || bytes.length === 0) {
      throw new TypeError(`webhook secret ${i + 1} is not valid base64`);
    }
    return bytes;
  });
  const keys = Promise.all(
    keyBytes.map((raw) =>
      crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
    ),
  );
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = options.now ?? Date.now;

  return {
    async verify(headers, body) {
      const id = header(headers, "webhook-id");
      const ts = header(headers, "webhook-timestamp");
      const sigs = header(headers, "webhook-signature");
      if (!id || !ts || !sigs) throw new WebhookVerificationError("missing_header");
      if (!/^-?\d+$/.test(ts)) throw new WebhookVerificationError("invalid_timestamp");
      if (Math.abs(now() / 1000 - Number(ts)) > tolerance) {
        throw new WebhookVerificationError("timestamp_out_of_range");
      }

      const prefix = encoder.encode(`${id}.${ts}.`);
      const payload = typeof body === "string" ? encoder.encode(body) : body;
      const signed = new Uint8Array(prefix.length + payload.length);
      signed.set(prefix);
      signed.set(payload, prefix.length);

      const expected = await Promise.all(
        (await keys).map(async (key) => {
          const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
          return encoder.encode(encodeBase64(mac));
        }),
      );
      for (const entry of sigs.split(" ")) {
        if (!entry.startsWith("v1,")) continue; // other versions are ignored
        const sig = encoder.encode(entry.slice(3));
        if (expected.some((want) => timingSafeEqual(sig, want))) return id;
      }
      throw new WebhookVerificationError("no_matching_signature");
    },
  };
}

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const record = headers as Record<string, string | string[] | undefined>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === name);
  const value = key === undefined ? undefined : record[key];
  return Array.isArray(value) ? value[0] : value;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function decodeBase64(s: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4 !== 0) return undefined;
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
