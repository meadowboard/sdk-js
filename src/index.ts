export { createClient, DEFAULT_USER_AGENT } from "./client.js";
export type { Client, ClientOptions, TokenSource } from "./client.js";
export { MeadowboardProblem, REQUEST_ID_HEADER, retryDelay, unwrap } from "./errors.js";
export type { FetchResult, ProblemDetails } from "./errors.js";
export type { components, operations, paths } from "./gen/schema.js";

import type { components } from "./gen/schema.js";
/** Schemas from the pinned OpenAPI document, e.g. `Schemas["Item"]`. */
export type Schemas = components["schemas"];
export { CursorTooOldError, EventFeed } from "./events/feed.js";
export type { Event, FeedOptions } from "./events/feed.js";
export {
  authorizationUrl,
  clientCredentials,
  createPkce,
  exchangeCode,
  oauthEndpoints,
  OAuthError,
  refreshingToken,
} from "./oauth/index.js";
export type {
  AuthorizationUrlOptions,
  ClientCredentialsOptions,
  ExchangeCodeOptions,
  Pkce,
  RefreshingTokenOptions,
  TokenSet,
} from "./oauth/index.js";
export { submitMutation } from "./mutations/submit.js";
export type { MutationRequest, MutationResult, SubmitOptions } from "./mutations/submit.js";
export { uuidv7 } from "./mutations/uuidv7.js";
export {
  createWebhookVerifier,
  DEFAULT_TOLERANCE_SECONDS,
  SECRET_PREFIX,
  WebhookVerificationError,
} from "./webhooks/index.js";
export type {
  WebhookErrorCode,
  WebhookHeaders,
  WebhookVerifier,
  WebhookVerifierOptions,
} from "./webhooks/index.js";
export { mutate } from "./mutations/mutate.js";
export type { MutateOptions } from "./mutations/mutate.js";
export { propose } from "./mutations/propose.js";
export type { ProposableMutationName, ProposeOptions } from "./mutations/propose.js";
export { mutationCatalog } from "./mutations/catalog.gen.js";
export type { Evidence, MutationArgs, MutationInfo, MutationName } from "./mutations/types.js";
export { eventTypes, isKnownEvent } from "./events/typed.js";
export type { EventPayloads, KnownEventType, TypedEvent } from "./events/typed.js";
export { CursorRepeatedError, paginate } from "./paginate.js";
export type { Page } from "./paginate.js";
