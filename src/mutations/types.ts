import type { components } from "../gen/schema.js";

type Schemas = components["schemas"];

/** The name of every mutation in the pinned specs. */
export type MutationName = Schemas["MutationName"];

/** The args of mutation `N`, e.g. `MutationArgs<"setStatus">`. */
export type MutationArgs<N extends MutationName> = Schemas[`${Capitalize<N>}Args` & keyof Schemas];

/** Evidence for a change: commits, pull requests, test results and links. */
export type Evidence = Schemas["Evidence"];

/** A mutation as the pinned specs define it. */
export interface MutationInfo {
  /** Latest version of the mutation's args. */
  readonly version: number;
  /** OAuth scopes the caller needs. */
  readonly scopes: readonly string[];
  /** Event types an applied mutation emits. */
  readonly events: readonly string[];
  /** Commutative mutations never conflict with concurrent edits. */
  readonly commutative: boolean;
}
