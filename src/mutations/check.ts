import type { MutationResult } from "./submit.js";

/**
 * A mutation the server answered but didn't make: it was rejected, or it
 * conflicts with a newer change.
 */
export class MutationError extends Error {
  readonly status: "conflict" | "rejected";
  /** Says why. Undefined for a conflict without a reason. */
  readonly reasonKey?: string;

  constructor(status: "conflict" | "rejected", reasonKey?: string) {
    super(`mutation ${status}${reasonKey ? `: ${reasonKey}` : ""}`);
    this.name = "MutationError";
    this.status = status;
    if (reasonKey) this.reasonKey = reasonKey;
  }
}

/**
 * Returns the result of an applied or proposed mutation, and throws a
 * {@link MutationError} for any other.
 *
 * ```ts
 * const result = checkMutation(await mutate(mb, "setStatus", { item_id, status_id }));
 * ```
 */
export function checkMutation(result: MutationResult): MutationResult {
  if (result.status === "applied" || result.status === "proposed") return result;
  const reason = "reason_key" in result && result.reason_key ? result.reason_key : undefined;
  throw new MutationError(result.status, reason);
}
