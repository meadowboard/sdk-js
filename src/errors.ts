import type { components } from "./gen/schema.js";

/** RFC 9457 problem details as the spec defines them. */
export type ProblemDetails = components["schemas"]["Problem"];

/**
 * Problem fields read from an error body. Any of them can be missing: the
 * body may come from a proxy or an older server rather than the API.
 */
type ReceivedProblem = Partial<ProblemDetails>;

/**
 * An error response from the API.
 *
 * `reasonKey` is a stable, localisable key. Match on it rather than on
 * `title` or `detail`, which are human-readable and may be translated.
 */
export class MeadowboardProblem extends Error {
  readonly status: number;
  readonly type?: string;
  readonly title?: string;
  readonly detail?: string;
  readonly reasonKey?: string;
  /** Identifies this occurrence: `urn:uuid:<request id>`. */
  readonly instance?: string;
  /**
   * The server's id for the request, from the `Meadowboard-Request-Id`
   * response header or, failing that, `instance`. Include it in bug
   * reports: operators use it to find the request in the server logs.
   */
  readonly requestId?: string;
  /**
   * How long the server asked the client to wait before retrying, in ms,
   * from the `Retry-After` header of a 429 or 503 response. Undefined when
   * the server sent none or an invalid one.
   */
  readonly retryAfterMs?: number;

  constructor(
    status: number,
    problem: Partial<ProblemDetails> = {},
    options: { retryAfterMs?: number; requestId?: string } = {},
  ) {
    const title = problem.title || `HTTP ${status}`;
    const requestId = options.requestId || requestIdFromInstance(problem.instance);
    let message = `meadowboard: ${status} ${title}`;
    if (problem.reason_key) message += ` (${problem.reason_key})`;
    if (problem.detail) message += `: ${problem.detail}`;
    if (requestId) message += ` [request ${requestId}]`;
    super(message);
    this.name = "MeadowboardProblem";
    // The HTTP status code is authoritative (RFC 9457, section 3.1.2).
    this.status = status;
    this.type = problem.type;
    this.title = problem.title;
    this.detail = problem.detail;
    this.reasonKey = problem.reason_key;
    this.instance = problem.instance;
    if (requestId) this.requestId = requestId;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

/** The response header that carries the server's id for the request. */
export const REQUEST_ID_HEADER = "Meadowboard-Request-Id";

function requestIdFromInstance(instance: string | undefined): string | undefined {
  return instance?.startsWith("urn:uuid:") ? instance.slice("urn:uuid:".length) : undefined;
}

/** The shape every client method resolves to. */
export interface FetchResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/**
 * Returns the data of a successful response, or throws a
 * {@link MeadowboardProblem} for an error response.
 */
export function unwrap<T>(result: FetchResult<T>): T {
  const { response } = result;
  if (response.ok) {
    return result.data as T;
  }
  const retryAfterMs =
    response.status === 429 || response.status === 503
      ? parseRetryAfter(response.headers.get("Retry-After"), Date.now())
      : undefined;
  // Only read the body as a problem when the server says it is JSON, so an
  // HTML or text error page from a proxy never fills in problem fields.
  const problem = isJSON(response.headers.get("Content-Type")) ? toProblem(result.error) : {};
  const requestId = response.headers.get(REQUEST_ID_HEADER)?.trim() || undefined;
  throw new MeadowboardProblem(response.status, problem, {
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(requestId ? { requestId } : {}),
  });
}

const maxRetryAfterMs = 24 * 60 * 60 * 1000;

/**
 * Parses a `Retry-After` value (delay-seconds or an HTTP date, RFC 9110
 * section 10.2.3) into milliseconds, capped at one day. Returns undefined
 * for a missing, invalid, zero or past value.
 *
 * @internal Exported for tests.
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const v = value.trim();
  let ms: number;
  if (/^\d+$/.test(v)) {
    ms = Number(v) * 1000;
  } else {
    const at = Date.parse(v);
    if (Number.isNaN(at)) return undefined;
    ms = at - now;
  }
  if (!(ms > 0)) return undefined;
  return Math.min(ms, maxRetryAfterMs);
}

/**
 * Returns how long to wait before retrying after `error`: the longer of
 * `backoffMs` and the server's `Retry-After`, capped at `limitMs`.
 */
export function retryDelay(error: unknown, backoffMs: number, limitMs: number): number {
  let ms = backoffMs;
  if (error instanceof MeadowboardProblem && error.retryAfterMs !== undefined) {
    ms = Math.max(ms, error.retryAfterMs);
  }
  return Math.min(ms, limitMs);
}

function isJSON(contentType: string | null): boolean {
  const type = contentType?.split(";")[0]?.trim().toLowerCase();
  return type === "application/problem+json" || type === "application/json";
}

function toProblem(error: unknown): ReceivedProblem {
  if (typeof error !== "object" || error === null || Array.isArray(error)) {
    return {};
  }
  const e = error as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    type: str(e.type),
    title: str(e.title),
    detail: str(e.detail),
    reason_key: str(e.reason_key),
    instance: str(e.instance),
  };
}
