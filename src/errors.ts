import type { components } from "./gen/schema.js";

/** RFC 9457 problem details as returned by the API. */
export type ProblemDetails = components["schemas"]["Problem"];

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

  constructor(status: number, problem: ProblemDetails = {}) {
    const title = problem.title || `HTTP ${status}`;
    let message = `meadowboard: ${status} ${title}`;
    if (problem.reason_key) message += ` (${problem.reason_key})`;
    if (problem.detail) message += `: ${problem.detail}`;
    super(message);
    this.name = "MeadowboardProblem";
    // The HTTP status code is authoritative (RFC 9457, section 3.1.2).
    this.status = status;
    this.type = problem.type;
    this.title = problem.title;
    this.detail = problem.detail;
    this.reasonKey = problem.reason_key;
  }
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
  throw new MeadowboardProblem(response.status, toProblem(result.error));
}

function toProblem(error: unknown): ProblemDetails {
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
  };
}
