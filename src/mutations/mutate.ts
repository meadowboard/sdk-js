import type { Client } from "../client.js";
import { mutationCatalog } from "./catalog.gen.js";
import { submitMutation } from "./submit.js";
import type { MutationResult, SubmitOptions } from "./submit.js";
import type { Evidence, MutationArgs, MutationName } from "./types.js";

export interface MutateOptions extends SubmitOptions {
  /** The item version the change is based on, used to detect conflicting edits. */
  baseItemVersion?: number;
  /** Supporting evidence, e.g. commits, PRs or test results. */
  evidence?: Evidence;
  /** Idempotency key. Generated (UUIDv7) when omitted. */
  clientMutationId?: string;
}

/**
 * Submits mutation `name` at its latest version, with `args` type-checked
 * against the pinned specs. Retries like {@link submitMutation}.
 *
 * ```ts
 * const result = await mutate(mb, "setStatus", { item_id, status_id }, { baseItemVersion: item.version });
 * ```
 *
 * Optional nullable args, such as `cycle_id` in `updateItemFields`, keep the
 * current value when omitted and clear it when set to `null`.
 */
export function mutate<N extends MutationName>(
  mb: Client,
  name: N,
  args: MutationArgs<N>,
  options: MutateOptions = {},
): Promise<MutationResult> {
  const { baseItemVersion, evidence, clientMutationId, ...submitOptions } = options;
  return submitMutation(
    mb,
    {
      name,
      version: mutationCatalog[name].version,
      args: args as Record<string, unknown>,
      ...(baseItemVersion !== undefined ? { baseItemVersion } : {}),
      ...(evidence ? { evidence } : {}),
      ...(clientMutationId ? { clientMutationId } : {}),
    },
    submitOptions,
  );
}
