/**
 * Answers calls of an app's MCP tools. Import it from
 * `@meadowboard/sdk/apptools`.
 *
 * An app declares its tools in its manifest (`mcp_tools`). When an agent
 * calls one, the Meadowboard server posts a signed call to the tool's
 * endpoint. The handler verifies the signature, runs the matching tool and
 * answers with its result.
 *
 * A tool that reads or changes workspace data sets `act_for_caller` in the
 * manifest. Its calls carry a short-lived token, and `call.client()` uses it:
 * it sees exactly what the caller sees, and its changes are reviewed as the
 * caller's would be. Never answer a call from the app's own client, which may
 * see more than the caller. See `specs/app-manifest.md` in
 * meadowboard/server.
 *
 * @module apptools
 */
import { createClient, type Client, type ClientOptions } from "../client.js";
import { MeadowboardProblem } from "../errors.js";
import { MutationError } from "../mutations/check.js";
import { WebhookVerificationError, type WebhookVerifier } from "../webhooks/index.js";

/** The largest call body accepted, in bytes. */
const maxBody = 1 << 20;

/** Ends a call just before the server stops waiting for it. */
const timeoutMs = 28_000;

/** One call of a tool. */
export interface ToolCall {
  id: string;
  tool: string;
  /** They match the tool's `input_schema`, but what they say is untrusted. */
  arguments: Record<string, unknown>;
  /** The caller, usually an agent. */
  actorId: string;
  /** The person the caller acts for. */
  onBehalfOfId?: string;
  /** Aborts when the server stops waiting for the answer. */
  signal: AbortSignal;
  /**
   * A client that acts for the caller. It works until shortly after the
   * call, so don't keep it. Throws a {@link NoAccessError} when the call has
   * no token.
   */
  client(): Client;
}

/** A tool's answer. */
export interface ToolResult {
  /** What the agent reads. */
  text: string;
  /** The same answer as data. */
  structured?: object;
  /** Resources the answer points to. */
  links?: readonly ToolLink[];
}

/** A `resource_link` of a {@link ToolResult}. */
export interface ToolLink {
  uri: string;
  name: string;
  description?: string;
}

/**
 * Answers one tool's calls. The caller sees the message of a
 * {@link ToolError} and the reason of a `MeadowboardProblem` or a
 * `MutationError`. Any other error is logged, and the caller is only told that
 * the call failed.
 */
export type Tool = (call: ToolCall) => Promise<ToolResult>;

/** A failure the caller is told about. */
export class ToolError extends Error {
  constructor(
    /** Says what went wrong, in a sentence. */
    message: string,
    /** A stable key for it. */
    readonly reasonKey?: string,
  ) {
    super(message);
    this.name = "ToolError";
  }
}

/**
 * A call carries no token: its tool doesn't set `act_for_caller`, or the
 * server is too old to support it.
 */
export class NoAccessError extends Error {
  constructor() {
    super("apptools: the call has no access token; does the tool set act_for_caller?");
    this.name = "NoAccessError";
  }
}

/** Receives the failures the caller isn't told about. */
export interface Logger {
  error(message: string, data: Record<string, unknown>): void;
}

export interface ToolHandlerOptions {
  /** Holds the app's signing secret. */
  verifier: WebhookVerifier;
  /** Options of `call.client()`. Its token is always the call's. */
  client: Omit<ClientOptions, "token">;
  /** The tools by their name in the manifest. Several can share an endpoint. */
  tools: Readonly<Record<string, Tool>>;
  /**
   * Tells the caller that a call failed for a reason only the log has. The
   * default is in English.
   */
  failedMessage?: string;
  /** Defaults to the console. */
  logger?: Logger;
}

/**
 * Creates a handler for the calls of an app's tools.
 *
 * ```ts
 * const handleTools = createToolHandler({
 *   verifier: createWebhookVerifier(signingSecret),
 *   client: { baseUrl: "https://example.meadowboard.com/v1" },
 *   tools: {
 *     rename: async (call) => {
 *       const { item_id, title } = call.arguments as { item_id: string; title: string };
 *       const result = checkMutation(await mutate(call.client(), "updateItemFields", { item_id, fields: { title } }));
 *       return { text: result.status, structured: { status: result.status } };
 *     },
 *   },
 * });
 * ```
 */
export function createToolHandler(options: ToolHandlerOptions): (request: Request) => Promise<Response> {
  const tools = new Map(Object.entries(options.tools));

  return async (request) => {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const body = await readBody(request);
    if (!body) return new Response(null, { status: 400 });
    let id: string;
    try {
      id = await options.verifier.verify(request.headers, body);
    } catch (e) {
      if (e instanceof WebhookVerificationError) return new Response(null, { status: 401 });
      throw e;
    }
    const parsed = parseCall(body);
    // The signed id must be the call's, so that a webhook delivery signed
    // with the same secret can't pass for a call.
    if (!parsed || parsed.id !== id) return new Response(null, { status: 400 });

    const { token, ...fields } = parsed;
    const call: ToolCall = {
      ...fields,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]),
      client() {
        if (!token) throw new NoAccessError();
        return createClient({ ...options.client, token });
      },
    };
    try {
      const tool = tools.get(call.tool);
      if (!tool) throw new ToolError("The app has no such tool.", "app_tool.not_found");
      const result = await tool(call);
      return Response.json({
        content: [
          { type: "text", text: result.text },
          ...(result.links ?? []).map((l) => ({
            type: "resource_link",
            uri: l.uri,
            name: l.name,
            ...(l.description ? { description: l.description } : {}),
          })),
        ],
        ...(result.structured ? { structuredContent: result.structured } : {}),
        isError: false,
      });
    } catch (e) {
      let text = explain(e);
      if (text === undefined) {
        (options.logger ?? console).error("apptools: a tool call failed", { tool: call.tool, call: call.id, error: e });
        text = options.failedMessage ?? "The app couldn't finish this call. Try again later.";
      }
      return Response.json({ content: [{ type: "text", text }], isError: true });
    }
  };
}

/** An error as the caller sees it, or undefined when it is internal. */
function explain(e: unknown): string | undefined {
  if (e instanceof ToolError) return e.reasonKey ? `${e.message} (${e.reasonKey})` : e.message;
  if (e instanceof MutationError) {
    return e.reasonKey ? `Rejected: ${e.reasonKey}.` : "Rejected: the item changed in the meantime.";
  }
  if (e instanceof MeadowboardProblem && e.status < 500 && e.reasonKey) return `Rejected: ${e.reasonKey}.`;
  return undefined;
}

/** Reads a body of at most {@link maxBody} bytes, or undefined for a larger one. */
async function readBody(request: Request): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (;;) {
    const next = await reader?.read();
    if (!next || next.done) break;
    size += next.value.length;
    if (size > maxBody) {
      await reader?.cancel();
      return undefined;
    }
    chunks.push(next.value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

type ParsedCall = Omit<ToolCall, "signal" | "client"> & { token?: string };

function parseCall(body: Uint8Array): ParsedCall | undefined {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
  if (!isObject(v)) return undefined;
  const { call_id, tool, arguments: args, actor_id, on_behalf_of_actor_id, access_token } = v;
  if (typeof call_id !== "string" || typeof tool !== "string" || typeof actor_id !== "string") return undefined;
  if (!isObject(args)) return undefined;
  return {
    id: call_id,
    tool,
    arguments: args,
    actorId: actor_id,
    ...(typeof on_behalf_of_actor_id === "string" ? { onBehalfOfId: on_behalf_of_actor_id } : {}),
    ...(typeof access_token === "string" && access_token ? { token: access_token } : {}),
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
