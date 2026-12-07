/**
 * Links pull requests, branches and commits on a code forge, such as GitHub
 * or Forgejo, to the Meadowboard items they name. Import it from
 * `@meadowboard/sdk/devlinks`.
 *
 * @module devlinks
 */
export { Linker } from "./linker.js";
export type { CommitEvent, Kind, Link, LinkerOptions, Logger, Messages, PullRequestEvent, Store } from "./linker.js";
export { closingRefs, refs } from "./refs.js";
