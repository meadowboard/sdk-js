import type { Client } from "../client.js";
import { MeadowboardProblem, retryDelay, unwrap } from "../errors.js";
import type { components } from "../gen/schema.js";
import type { Evidence } from "./types.js";
import { uuidv7 } from "./uuidv7.js";

/**
 * The server's answer to a mutation. Check `status`: `applied`, `proposed`
 * (`proposal_id` is set), `conflict` (`current` holds the current values) or
 * `rejected` (`reason_key` says why).
 */
export type MutationResult = components["schemas"]["MutationResult"];

export interface MutationRequest {
  /** The mutation's name and version, e.g. `setStatus`, 1. */
  name: string;
  version: number;
  /** The mutation's arguments. */
  args?: Record<string, unknown>;
  /** The item version the change is based on, used to detect conflicting edits. */
  baseItemVersion?: number;
  /** Supporting evidence, e.g. commits, PRs or test results. */
  evidence?: Evidence;
  /**
   * Identifies the mutation for idempotency. Generated (UUIDv7) when omitted.
   * Set it yourself to make retries across restarts idempotent too.
   */
  clientMutationId?: string;
}

export interface SubmitOptions {
  /** Attempts per mutation. Defaults to 5. */
  maxAttempts?: number;
  /** First retry delay in ms. Defaults to 500. */
  minBackoffMs?: number;
  /** Cap for the retry delay in ms. Defaults to 30000. */
  maxBackoffMs?: number;
  signal?: AbortSignal;
}

/**
 * Submits a named mutation, the only way to change data.
 *
 * Network errors, 429 and 5xx are retried with the same
 * `client_mutation_id`, so a retry never applies a change twice. Conflicts,
 * proposals and rejections are results, not errors; other error responses
 * throw {@link MeadowboardProblem}.
 *
 * ```ts
 * const result = await submitMutation(mb, { name: "setStatus", version: 1, args: { item_id, status_id } });
 * // or, with args type-checked: await mutate(mb, "setStatus", { item_id, status_id });
 * if (result.status === "conflict") console.log(result.current);
 * ```
 */
export async function submitMutation(
  mb: Client,
  request: MutationRequest,
  options: SubmitOptions = {},
): Promise<MutationResult> {
  if (!request.name || !(request.version > 0)) {
    throw new TypeError("mutations: name and a positive version are required");
  }
  // Mutation is a union keyed by name; the envelope fields are the same for
  // every member, so build it once and let the server validate the args.
  type Body = components["schemas"]["Mutation"];
  const body = {
    client_mutation_id: request.clientMutationId ?? uuidv7(),
    name: request.name,
    version: request.version,
    args: request.args ?? {},
    ...(request.baseItemVersion !== undefined ? { base: { item_version: request.baseItemVersion } } : {}),
    ...(request.evidence ? { evidence: request.evidence } : {}),
  } as Body;
  const maxAttempts = options.maxAttempts ?? 5;
  const maxBackoff = options.maxBackoffMs ?? 30_000;
  let backoff = options.minBackoffMs ?? 500;

  for (let attempt = 1; ; attempt++) {
    let lastError: unknown;
    try {
      const result = await mb.POST("/mutations", {
        body,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      return unwrap(result);
    } catch (e) {
      if (options.signal?.aborted) throw e;
      if (e instanceof MeadowboardProblem && e.status !== 429 && e.status < 500) throw e;
      lastError = e;
    }
    if (attempt >= maxAttempts) {
      throw new Error(`mutations: ${request.name} failed after ${attempt} attempts`, { cause: lastError });
    }
    await sleep(retryDelay(lastError, backoff, maxBackoff), options.signal);
    backoff = Math.min(backoff * 2, maxBackoff);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
