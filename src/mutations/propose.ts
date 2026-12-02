import type { Client } from "../client.js";
import type { components } from "../gen/schema.js";
import { mutationCatalog } from "./catalog.gen.js";
import { mutate, type MutateOptions } from "./mutate.js";
import type { MutationResult } from "./submit.js";
import type { MutationArgs } from "./types.js";
import { uuidv7 } from "./uuidv7.js";

/** The mutations an agent may propose for a person to review. */
export type ProposableMutationName = components["schemas"]["ProposedMutation"]["name"];

export interface ProposeOptions extends Omit<MutateOptions, "baseItemVersion"> {
  /** Why the change is proposed, for the reviewer (Markdown). */
  rationale?: string;
  /**
   * The item version the proposed change is based on. When the proposal is
   * approved, the server checks it against the item as it is then.
   */
  baseItemVersion?: number;
  /** Id of the new proposal. Generated (UUIDv7) when omitted. */
  proposalId?: string;
}

/**
 * Proposes mutation `name` for a person to review instead of applying it,
 * by submitting `createProposal`. `args` are type-checked against the
 * pinned specs, like {@link mutate}. The token needs the `items:propose`
 * scope.
 *
 * ```ts
 * await propose(mb, "linkItems", { from_item_id, to_item_id, kind: "duplicates" }, {
 *   rationale: "Same crash, same stack trace.",
 * });
 * ```
 *
 * The proposal id is generated once, so retries never create a second
 * proposal.
 */
export function propose<N extends ProposableMutationName>(
  mb: Client,
  name: N,
  args: MutationArgs<N>,
  options: ProposeOptions = {},
): Promise<MutationResult> {
  const { rationale, baseItemVersion, proposalId, ...mutateOptions } = options;
  return mutate(
    mb,
    "createProposal",
    {
      proposal_id: proposalId ?? uuidv7(),
      mutation: {
        name,
        version: mutationCatalog[name].version,
        // The spec types the held args as a plain object; MutationArgs<N>
        // has already checked them.
        args: args as unknown as Record<string, never>,
        ...(baseItemVersion !== undefined ? { base: { item_version: baseItemVersion } } : {}),
      },
      ...(rationale !== undefined ? { rationale_md: rationale } : {}),
    },
    mutateOptions,
  );
}
