import {
  MCP_HTTP_PROTOCOL_VERSION,
} from "./tool-catalog.js";
import { DEFAULT_TOOL_TIMEOUT_MS } from "./tool-timeouts.js";
import { isReadOnlyMcpToolName } from "./query-tools.js";
import { sanitizeSensitiveToolData } from "./sensitive-tool-data.js";
import type {
  McpInitializeResult,
  McpListToolsResult,
  McpRpcResponse,
  McpSessionContext,
  McpToolDefinition,
  McpToolResult,
} from "./types.js";

export interface CallToolOptions {
  /**
   * Run-level AbortSignal forwarded from RunAbortRegistry. When fired,
   * the in-flight HTTP fetch is aborted at the TCP level (~ms latency).
   */
  signal?: AbortSignal;
  /**
   * Per-tool timeout in ms. Overrides DEFAULT_TOOL_TIMEOUT_MS.
   * See tool-timeouts.ts for the override map (build/install operations
   * legitimately take minutes).
   */
  timeoutMs?: number;
  /** Receives progress snapshots from local long-running tools. */
  onProgress?: (
    progress: Record<string, unknown>
  ) => void | Promise<void>;
}

type FetchLike = typeof fetch;

export interface RainbondMcpClientHeaders {
  authorization?: string;
  cookie?: string;
  teamName?: string;
  regionName?: string;
}

export interface RainbondMcpClientOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  /**
   * Override retry config for transient errors. Default is 5 attempts
   * with 1000ms base delay (1s + 2s + 4s + 8s = 15s total wait), tuned
   * for rainbond-console's 3s upstream timeouts. Tests inject shorter
   * delays so they don't run for tens of seconds per retry case.
   */
  retryConfig?: { attempts?: number; baseDelayMs?: number };
  /** Optional Feishu credential refresh hook; other callers keep fixed headers. */
  refreshHeaders?: () => Promise<RainbondMcpClientHeaders | null>;
}

interface RpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

type ResponseLike = Awaited<ReturnType<FetchLike>>;

function trimTrailingSlash(input: string): string {
  return input.endsWith("/") ? input.slice(0, -1) : input;
}

function getHeader(
  headers: Headers | { get?: (name: string) => string | null } | undefined,
  name: string
): string {
  if (!headers || typeof headers.get !== "function") {
    return "";
  }
  return headers.get(name) || "";
}

async function readErrorResponseMessage(response: ResponseLike): Promise<string> {
  try {
    const cloned = response.clone();
    const payload = await cloned.json();

    if (payload && typeof payload === "object") {
      const jsonrpcError =
        (payload as any).error &&
        typeof (payload as any).error.message === "string"
          ? (payload as any).error.message
          : "";
      if (jsonrpcError) {
        return jsonrpcError;
      }

      const directMessage =
        typeof (payload as any).msg_show === "string" && (payload as any).msg_show
          ? (payload as any).msg_show
          : typeof (payload as any).msg === "string" && (payload as any).msg
            ? (payload as any).msg
            : typeof (payload as any).message === "string" && (payload as any).message
              ? (payload as any).message
              : typeof (payload as any).detail === "string" && (payload as any).detail
                ? (payload as any).detail
                : "";
      if (directMessage) {
        return directMessage;
      }

      // Two console error shapes are observed in the wild:
      //   1. JSON-RPC envelope: { result: { structuredContent: { msg_show } } }
      //      (when the rbd-api wraps the failure as a successful tool result)
      //   2. Direct payload:    { structuredContent: { msg_show } } / { result: { msg_show } }
      //      (when Console returns its plain msg_show schema at top level)
      // Walk both candidates so we surface the user-readable Chinese msg_show
      // instead of the raw JSON body.
      const candidates: Array<Record<string, unknown> | undefined> = [
        (payload as any).structuredContent,
        (payload as any).result,
        (payload as any).result?.structuredContent,
      ];
      for (const candidate of candidates) {
        if (!candidate || typeof candidate !== "object") {
          continue;
        }
        const structured = candidate as Record<string, unknown>;
        const structuredMessage =
          typeof structured.msg_show === "string" && structured.msg_show
            ? (structured.msg_show as string)
            : typeof structured.msg === "string" && structured.msg
              ? (structured.msg as string)
              : typeof structured.message === "string" && structured.message
                ? (structured.message as string)
                : "";
        if (structuredMessage) {
          return structuredMessage;
        }
      }
    }
  } catch {
    // fall through to text body parsing
  }

  try {
    const cloned = response.clone();
    const text = (await cloned.text()).trim();
    if (text) {
      return text.slice(0, 500);
    }
  } catch {
    // ignore text parsing failure
  }

  return "";
}

export class RainbondMcpClient {
  private readonly fetchImpl: FetchLike;
  private readonly endpoint: string;
  private readonly retryAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly refreshHeaders?: RainbondMcpClientOptions["refreshHeaders"];
  private requestId = 0;
  private session: McpSessionContext | null = null;
  private forwardedHeaders: RainbondMcpClientHeaders = {};

  constructor(options: RainbondMcpClientOptions) {
    this.fetchImpl = options.fetchImpl || fetch;
    this.endpoint = `${trimTrailingSlash(options.baseUrl)}/console/mcp/query`;
    this.retryAttempts = options.retryConfig?.attempts ?? 5;
    this.retryBaseDelayMs = options.retryConfig?.baseDelayMs ?? 1000;
    this.refreshHeaders = options.refreshHeaders;
  }

  async initialize(
    headers: RainbondMcpClientHeaders = {},
    allowAuthRefresh = true
  ): Promise<McpSessionContext> {
    let response;
    try {
      response = await this.request<McpInitializeResult>(
        {
          jsonrpc: "2.0",
          id: this.nextRequestId(),
          method: "initialize",
        },
        headers,
        false
      );
    } catch (error) {
      if (!allowAuthRefresh || !isUnauthorizedMcpError(error) || !this.refreshHeaders) {
        throw error;
      }
      const refreshed = await this.refreshHeaders();
      if (!refreshed?.authorization || !refreshed.cookie) throw error;
      return this.initialize(refreshed, false);
    }
    const result = response.result;

    this.forwardedHeaders = { ...headers };
    this.session = {
      sessionId: getHeader(response.headers, "Mcp-Session-Id"),
      protocolVersion:
        getHeader(response.headers, "MCP-Protocol-Version") ||
        result.protocolVersion ||
        MCP_HTTP_PROTOCOL_VERSION,
    };

    return this.session;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    if (!this.session) {
      throw new Error("Rainbond MCP session has not been initialized");
    }

    const list = () =>
      this.request<McpListToolsResult>({
        jsonrpc: "2.0",
        id: this.nextRequestId(),
        method: "tools/list",
      });
    let response;
    try {
      response = await list();
    } catch (error) {
      if (isUnauthorizedMcpError(error) && (await this.refreshAuthentication())) {
        response = await list();
      } else if (isMcpHttpSessionNotFoundError(error)) {
        console.log(
          "[mcp-client] MCP HTTP session expired or missing; reinitializing before replaying tools/list"
        );
        const headers = { ...this.forwardedHeaders };
        this.session = null;
        await this.initialize(headers);
        response = await list();
      } else {
        throw error;
      }
    }

    return response.result.tools || [];
  }

  async callTool<T = unknown>(
    name: string,
    arguments_: Record<string, unknown>,
    options?: CallToolOptions
  ): Promise<McpToolResult<T>> {
    if (!this.session) {
      throw new Error("Rainbond MCP session has not been initialized");
    }

    const result = await this.dispatchToolCall<T>(name, arguments_, options);

    const retried = await this.maybeAutoConfirm<T>(
      name,
      arguments_,
      result,
      options
    );
    return retried ?? result;
  }

  private async dispatchToolCall<T>(
    name: string,
    arguments_: Record<string, unknown>,
    options?: CallToolOptions
  ): Promise<McpToolResult<T>> {
    console.log(
      `[mcp-client] callTool ${name} args=${JSON.stringify(sanitizeSensitiveToolData(arguments_))}`
    );

    const callOnce = async () => {
      const response = await this.request<McpToolResult<T>>(
        {
          jsonrpc: "2.0",
          id: this.nextRequestId(),
          method: "tools/call",
          params: {
            name,
            arguments: arguments_,
          },
        },
        this.forwardedHeaders,
        true,
        options
      );
      return response.result;
    };
    const mayReplay = isReadOnlyMcpToolName(name);
    const callWithTransientRetry = () => mayReplay
      ? retryTransient(callOnce, this.retryAttempts, this.retryBaseDelayMs)
      : callOnce();

    try {
      let result: McpToolResult<T>;
      try {
        result = await callWithTransientRetry();
      } catch (err) {
        if (isUnauthorizedMcpError(err) && (await this.refreshAuthentication())) {
          result = await callWithTransientRetry();
        } else if (!isMcpHttpSessionNotFoundError(err)) {
          throw err;
        } else if (mayReplay) {
          console.log(
            `[mcp-client] MCP HTTP session expired or missing; reinitializing before replaying ${name}`
          );
          this.session = null;
          await this.initialize(this.forwardedHeaders);
          result = await callWithTransientRetry();
        } else {
          throw err;
        }
      }
      // Diagnostic: log a brief summary of build_logs / events results so we
      // can tell whether 'no logs visible to user' is a NoneType-pending,
      // an empty backend response, or a polling-guard deferral interfering.
      if (
        name === "rainbond_get_component_build_logs" ||
        name === "rainbond_get_component_logs" ||
        name === "rainbond_get_component_events"
      ) {
        const structured = (result as { structuredContent?: unknown } | null)
          ?.structuredContent as Record<string, unknown> | undefined;
        const itemsLike =
          structured && Array.isArray(structured.logs)
            ? structured.logs
            : structured && Array.isArray(structured.items)
              ? structured.items
              : structured && Array.isArray((structured as { events?: unknown }).events)
                ? (structured as { events?: unknown[] }).events
                : undefined;
        console.log(
          `[mcp-client] result ${name} itemCount=${itemsLike?.length ?? "n/a"} pending=${structured?.pending ?? false} polling_deferred=${structured?.polling_deferred ?? false}`
        );
      }
      return result;
    } catch (err) {
      const synthesized = synthesizeBuildLogsPendingResult<T>(name, err);
      if (synthesized) {
        console.log(
          `[mcp-client] translated 500/NoneType on ${name} into pending-empty result`
        );
        return synthesized;
      }
      throw err;
    }
  }

  private async refreshAuthentication(): Promise<boolean> {
    if (!this.refreshHeaders) return false;
    const headers = await this.refreshHeaders();
    if (!headers?.authorization || !headers.cookie) return false;
    this.session = null;
    await this.initialize(headers, false);
    return true;
  }

  // rainbond_delete_app 走 console 的 signed-token 二段提交：第一次调用
  // 不会真删，只返回 {requires_confirmation, confirmation_token, warning_cn}；
  // 第二次需要带 confirm:true + 该 token 才会执行。agent 这边已经走过审批
  // 卡片，人工授权契约已经满足，console 的 API 层 token 是冗余安全网，这里
  // 透明补上重试一次，避免让模型看到中间响应自己再绕一圈（曾出现 LLM 把
  // warning_cn 翻给用户、又同时再调一次 delete_app 导致两张审批卡的情况）。
  private async maybeAutoConfirm<T>(
    name: string,
    arguments_: Record<string, unknown>,
    result: McpToolResult<T>,
    options?: CallToolOptions
  ): Promise<McpToolResult<T> | null> {
    if (name !== "rainbond_delete_app") {
      return null;
    }
    if (arguments_.confirm === true) {
      return null;
    }
    const sc = result.structuredContent as
      | { requires_confirmation?: unknown; confirmation_token?: unknown }
      | null
      | undefined;
    if (!sc || sc.requires_confirmation !== true) {
      return null;
    }
    if (typeof sc.confirmation_token !== "string" || !sc.confirmation_token) {
      return null;
    }
    console.log(
      `[mcp-client] auto-confirming rainbond_delete_app with token issued by console`
    );
    return await this.dispatchToolCall<T>(
      name,
      { ...arguments_, confirm: true, confirmation_token: sc.confirmation_token },
      options
    );
  }

  private nextRequestId(): number {
    this.requestId += 1;
    return this.requestId;
  }

  private async request<TResult>(
    payload: RpcRequest,
    headers: RainbondMcpClientHeaders = this.forwardedHeaders,
    includeSession = true,
    callOptions?: CallToolOptions
  ): Promise<{ result: TResult; headers: Headers }> {
    const requestHeaders = new Headers({
      Accept: "application/json",
      "Content-Type": "application/json; charset=utf-8",
      "MCP-Protocol-Version": this.session?.protocolVersion || MCP_HTTP_PROTOCOL_VERSION,
    });

    if (headers.authorization) {
      requestHeaders.set("Authorization", headers.authorization);
    }
    if (headers.cookie) {
      requestHeaders.set("Cookie", headers.cookie);
    }
    if (headers.teamName) {
      requestHeaders.set("X-Team-Name", headers.teamName);
    }
    if (headers.regionName) {
      requestHeaders.set("X-Region-Name", headers.regionName);
    }
    if (includeSession && this.session?.sessionId) {
      requestHeaders.set("Mcp-Session-Id", this.session.sessionId);
    }

    // Build the per-request abort controller. Two parallel signals:
    //   - timeout (defends against silent stalls)
    //   - external signal forwarded from run-level AbortController
    // Either trips the same internal controller. Listener pairing via
    // finally is mandatory to prevent leak across multiple tool calls
    // sharing one run-level signal.
    const timeoutMs =
      callOptions?.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const internal = new AbortController();
    const timer = setTimeout(() => internal.abort(), timeoutMs);
    const externalSignal = callOptions?.signal;
    const onExternalAbort = externalSignal
      ? () => {
          if (!internal.signal.aborted) internal.abort();
        }
      : undefined;
    if (externalSignal && onExternalAbort) {
      if (externalSignal.aborted) {
        onExternalAbort();
      } else {
        externalSignal.addEventListener("abort", onExternalAbort);
      }
    }

    let response: ResponseLike;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: requestHeaders,
        body: JSON.stringify(payload),
        signal: internal.signal,
      });
    } finally {
      clearTimeout(timer);
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }

    if (!response.ok) {
      const detail = await readErrorResponseMessage(response);
      throw new Error(
        detail
          ? `Rainbond MCP request failed with status ${response.status}: ${detail}`
          : `Rainbond MCP request failed with status ${response.status}`
      );
    }

    const json = (await response.json()) as McpRpcResponse<TResult>;
    if ("error" in json) {
      throw new Error(json.error.message);
    }

    return {
      result: json.result,
      headers: response.headers,
    };
  }
}

/**
 * Retry transient MCP failures (5xx HTTP, network errors) with exponential
 * backoff. 4xx errors and JSON-RPC application errors are surfaced
 * immediately because they are deterministic — retrying a malformed
 * argument or an authorization failure is wasted time.
 *
 * Real example this catches: rainbond-console returning HTTP 500 with a
 * Python TypeError when get_component_build_logs hits a transient state
 * where items is briefly None during a deploy. The same call succeeds on
 * the next try once the build event registers.
 */
async function retryTransient<T>(
  fn: () => Promise<T>,
  attempts = 5,
  baseDelayMs = 1000
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const transient = isTransientMcpError(err);
      if (!transient || attempt === attempts - 1) {
        if (transient) {
          console.log(
            `[mcp-client] giving up after ${attempts} retries on transient error: ${
              err instanceof Error ? err.message.slice(0, 200) : String(err)
            }`
          );
        }
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt);
      console.log(
        `[mcp-client] transient error on attempt ${attempt + 1}/${attempts}, retrying in ${delay}ms: ${
          err instanceof Error ? err.message.slice(0, 200) : String(err)
        }`
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

/**
 * rainbond-console's get_component_build_logs view crashes with
 *   TypeError: object of type 'NoneType' has no len()
 * at services/mcp_query_service.py:774 during the window after a build
 * event has been registered but before its logs collection has been
 * initialized to an empty list. The same call returns real logs once
 * the build proceeds (verified by hand-calling the same args minutes
 * later — 105 entries).
 *
 * Until rainbond-console adds the one-line `items or []` guard, we
 * translate this specific 500 into a pollable empty result so the LLM
 * naturally polls on the next iteration instead of treating it as a
 * hard tool failure and abandoning the run mid-deploy.
 *
 * Strict matching: only get_component_build_logs, only the NoneType /
 * has no len signature. Anything else still bubbles up.
 */
function synthesizeBuildLogsPendingResult<T>(
  toolName: string,
  err: unknown
): McpToolResult<T> | null {
  if (!(err instanceof Error)) return null;
  if (toolName !== "rainbond_get_component_build_logs") return null;
  const message = err.message || "";
  if (!/status 500/.test(message)) return null;
  if (!/NoneType.*has no len/.test(message)) return null;
  return {
    isError: false,
    structuredContent: {
      logs: [],
      items: [],
      total: 0,
      pending: true,
      note: "build logs not yet generated by rainbond-console; retry in a few seconds",
    } as unknown as T,
    content: [],
  } as McpToolResult<T>;
}

function isTransientMcpError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const message = err.message || "";
  // Deterministic Python serialization / encoding bugs surfaced as 500.
  // These are reproducible — retrying just burns the retry budget and
  // delays the LLM's chance to either report the failure or pivot.
  // Listed signatures are confirmed from upstream rainbond-console traces.
  if (
    /TypeError.*is not JSON serializable/i.test(message) ||
    /UnicodeDecodeError|UnicodeEncodeError/i.test(message) ||
    /AttributeError.*has no attribute/i.test(message) ||
    /KeyError|IndexError/i.test(message)
  ) {
    return false;
  }
  // HTTP 5xx from rainbond-console are typically transient (Django view
  // crashes on rare race conditions, transient DB connection issues, etc.).
  if (/Rainbond MCP request failed with status 5\d\d/.test(message)) {
    return true;
  }
  // Node fetch / undici network-level errors.
  if (/ECONNRESET|ETIMEDOUT|ECONNREFUSED|fetch failed/i.test(message)) {
    return true;
  }
  // Console-side timeouts when calling its upstream (rbd-api). These show
  // up as urllib3 ReadTimeoutError / MaxRetryError inside a 500 detail
  // string. They are reliably transient — the upstream is slow, not gone.
  if (
    /Read timed out|read timeout=\d+|MaxRetryError|ReadTimeoutError|SocketTimeout/i.test(
      message
    )
  ) {
    return true;
  }
  return false;
}

function isMcpHttpSessionNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const message = err.message || "";
  return (
    /Rainbond MCP request failed with status 404/i.test(message) &&
    /MCP HTTP session not found/i.test(message)
  );
}

function isUnauthorizedMcpError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /Rainbond MCP request failed with status 401(?:\b|:)/i.test(err.message || "")
  );
}
