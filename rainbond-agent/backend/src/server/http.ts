import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { URL } from "node:url";
import { z } from "zod";
import {
  resolveRequestActor,
  type AuthSubjectResolverLike,
} from "./auth/auth-middleware.js";
import { AuthSubjectResolver } from "./auth/auth-subject-resolver.js";
import { createServerConfig, type ServerConfig } from "./config/server-config.js";
import { createCopilotController } from "./controllers/copilot-controller.js";
import { NotFoundError } from "./errors.js";
import { createSseBroker } from "./events/sse-broker.js";
import { RainbondMcpClient } from "./integrations/rainbond-mcp/client.js";
import { createRecoverableRunResumer } from "./runtime/run-resumer.js";
import { initRunAbortRegistry } from "./runtime/run-abort-registry.js";
import {
  runStartupRecovery,
  startRecoveryCron,
} from "./runtime/recovery-cron.js";
import type { ServerChatClient } from "./runtime/server-llm-executor.js";
import type { RainbondQueryToolClient } from "./integrations/rainbond-mcp/query-tools.js";
import {
  createSkillRouter,
  type SkillRouter,
  type SkillRouterClient,
} from "./skills/skill-router.js";
import {
  getCurrentSkillSource,
  getRegisteredSkills,
  getSkillRegistryLoadedAt,
  performSkillReload,
} from "./skills/skill-registry.js";
import { createLicenseAwareSkillRouter } from "./skills/license-aware-skill-router.js";
import { routeSkillAdmin } from "./admin/skills-admin.js";
import {
  createSkillSummarizer,
  type WorkflowSummarizer,
} from "./skills/skill-summarizer.js";
import type { LoopLLMClient } from "./workflows/loop-runner.js";
import type { LLMConfig, ToolDefinition } from "../llm/types.js";
import { OpenAIClient } from "../llm/openai-client.js";
import { CustomAnthropicClient } from "../llm/custom-anthropic-client.js";
import { getLLMConfig } from "../llm/config.js";
import {
  DefaultCompactionService,
  createTracePublisher,
  type CompactionService,
} from "./runtime/compaction.js";
import { createConsoleLlmConfigProvider } from "./runtime/llm-config-provider.js";
import { createServerChatClientResolver } from "./runtime/server-chat-client-resolver.js";
import {
  createConsoleAgentServiceMcpCredentialProvider,
  createConsoleDelegatedMcpCredentialProvider,
  createConsoleGroupDelegatedMcpCredentialProvider,
  createConsoleServiceMcpCredentialProvider,
  type ServiceMcpCredentials,
} from "./runtime/service-mcp-credential-provider.js";
import { PersistedEventPublisher } from "./events/persisted-event-publisher.js";
import { BlockEventSequenceAllocator } from "./events/event-sequence-allocator.js";
import { createTelemetryClient } from "./telemetry/telemetry-client.js";
import { resolveInstallIdSync } from "./telemetry/platform-id.js";
import { classifyMcpError } from "./telemetry/mcp-error-classifier.js";
import { type ApprovalStore } from "./stores/approval-store.js";
import { type ApprovalPolicyStore } from "./stores/approval-policy-store.js";
import { type ApprovalPolicyRecord } from "./stores/approval-policy-store.js";
import { type EventStore } from "./stores/event-store.js";
import { type RunStore } from "./stores/run-store.js";
import { type SessionStore } from "./stores/session-store.js";
import { type OperationRecordStore } from "./stores/operation-record-store.js";
import { type KubeCredentialStore } from "./stores/kube-credential-store.js";
import {
  type ScheduledTaskRunEventRecord,
  type ScheduledTaskStore,
} from "./stores/scheduled-task-store.js";
import { type FeishuStore } from "./stores/feishu-store.js";
import { BindingService } from "./channels/feishu/binding-service.js";
import { GroupAuthorizationService } from "./channels/feishu/group-authorization-service.js";
import { FeishuClientRuntime, type FeishuClientSdk } from "./channels/feishu/client.js";
import { FeishuInboxWorker } from "./channels/feishu/inbox-worker.js";
import type { ApprovalActionPreflight } from "./channels/feishu/event-dispatcher.js";
import { validateFeishuApprovalAction } from "./channels/feishu/approval-action-validator.js";
import { FeishuCardKitAdapter } from "./channels/feishu/cardkit-adapter.js";
import { createFeishuSdk } from "./channels/feishu/sdk-factory.js";
import {
  FeishuCardProjector,
  projectFeishuEventSafely,
} from "./channels/feishu/card-projector.js";
import { FeishuOutboxWorker } from "./channels/feishu/outbox-worker.js";
import { FeishuCardRecoveryWorker } from "./channels/feishu/card-recovery-worker.js";
import { ScheduledTaskFeishuNotifier } from "./channels/feishu/scheduled-task-notifier.js";
import { createStores as createStoresFromFactory } from "./stores/store-factory.js";
import type { TransactionRunner } from "./db/transaction-runner.js";
import type { RequestActor } from "../shared/types.js";
import { OperationLogProjector } from "./operation-records/operation-log-projector.js";
import { RainSkillsAuditClient } from "./operation-records/rainskills-audit-client.js";
import { RainSkillsAuditImporter } from "./operation-records/rainskills-audit-importer.js";
import {
  FileKubeCredentialProvider,
  type KubeCredentialProvider,
} from "./integrations/kubernetes/kube-credential-provider.js";
import { DBKubeCredentialProvider } from "./integrations/kubernetes/db-kube-credential-provider.js";
import { KubeOperationService } from "./integrations/kubernetes/kube-operation-service.js";
import { createKubernetesToolClient } from "./integrations/kubernetes/kube-tool-client.js";
import { KubernetesLicenseService } from "./integrations/kubernetes/kubernetes-license-service.js";
import { createKubeSecretCrypto } from "./integrations/kubernetes/kube-secret-crypto.js";
import type { KubeSecretCrypto } from "./integrations/kubernetes/kube-secret-crypto.js";
import {
  importKubeconfig,
  toSummary as kubeCredentialToSummary,
} from "./integrations/kubernetes/kubeconfig-importer.js";
import { buildInClusterKubeconfig } from "./integrations/kubernetes/in-cluster-kubeconfig.js";
import {
  createFeishuScopedToolClient,
  isInternalFeishuActor,
  requireFeishuMcpCredentials,
} from "./channels/feishu/readonly-policy.js";
import { FeishuRuntimeConfigService } from "./services/feishu-runtime-config-service.js";
import { CredentialEncryptionStatusService } from "./services/credential-encryption-status-service.js";
import { isSessionOwnedByActor } from "./services/copilot-session-service.js";

const kubeCredentialProfileSchema = z.enum(["ops", "readonly"]);
const feishuConfigTestSchema = z
  .object({
    app_id: z.string().trim().min(1).max(128),
    app_secret: z.string().max(512).optional(),
  })
  .strict();
const kubeCredentialSourceSchema = z.enum([
  "in_cluster",
  "bootstrap",
  "manual_import",
  "sync",
]);

function parseKubeCredentialProfile(value: unknown) {
  const parsed = kubeCredentialProfileSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw Object.assign(
    new Error("credential_profile must be ops or readonly"),
    { statusCode: 400, code: "invalid_credential_profile" }
  );
}

function parseKubeCredentialSource(value: unknown) {
  const parsed = kubeCredentialSourceSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw Object.assign(new Error("invalid Kubernetes credential source"), {
    statusCode: 400,
    code: "invalid_credential_source",
  });
}

function toApprovalPolicyJson(policy: ApprovalPolicyRecord) {
  return {
    policy_id: policy.policyId,
    enterprise_id: policy.enterpriseId,
    user_id: policy.userId,
    session_id: policy.sessionId,
    kind: policy.kind,
    target_key: policy.targetKey || null,
    operation_key: policy.operationKey || null,
    max_risk: policy.maxRisk,
    source: policy.source,
    created_by: policy.createdBy,
    expires_at: policy.expiresAt,
    created_at: policy.createdAt,
  };
}

interface CopilotStores {
  sessionStore: SessionStore;
  runStore: RunStore;
  approvalStore: ApprovalStore;
  approvalPolicyStore: ApprovalPolicyStore;
  eventStore: EventStore;
  operationRecordStore: OperationRecordStore;
  kubeCredentialStore: KubeCredentialStore;
  scheduledTaskStore: ScheduledTaskStore;
  feishuStore: FeishuStore;
  feishuRuntimeConfigStore: import("./stores/feishu-runtime-config-store.js").FeishuRuntimeConfigStore;
  txRunner: TransactionRunner;
  cleanup: Array<() => Promise<void> | void>;
}

type FactoryParams = {
  actor: RequestActor;
  sessionId: string;
  runId?: string;
};

export interface CreateCopilotApiServerOptions {
  env?: Record<string, string | undefined>;
  config?: Partial<ServerConfig>;
  authSubjectResolver?: AuthSubjectResolverLike;
  feishuBindingService?: BindingService;
  /** Production bootstrap opt-in; tests and embedded servers stay offline by default. */
  enableFeishuClientLifecycle?: boolean;
  feishuSdkFactory?: (config: ServerConfig["feishu"]) => FeishuClientSdk;
  skillRouter?: SkillRouter;
  workflowSummarizer?: WorkflowSummarizer;
  loopLLMClient?: LoopLLMClient;
  /**
   * Test/embed override for the workflow tool client factory. Bypasses
   * the MCP initialize step when tests do not exercise the real Console
   * transport.
   */
  workflowToolClientFactory?: (params: FactoryParams) =>
    | Promise<RainbondMcpClient>
    | RainbondMcpClient;
  /**
   * Test/embed override for the query tool client factory.
   */
  queryToolClientFactory?: (params: FactoryParams) =>
    | Promise<RainbondQueryToolClient>
    | RainbondQueryToolClient;
  /**
   * Test/embed override for the LLM client used by the in-loop executor.
   * Pass `null` to explicitly disable the executor — by default it lazily
   * initializes an OpenAI/Anthropic client via getLLMConfig() if the env
   * has VITE_OPENAI_API_KEY etc. (which vitest auto-loads from .env).
   * Tests that exercise legacy/approval flows must opt out so the LLM
   * does not race past the deterministic planner.
   */
  llmClient?: ServerChatClient | null;
  llmConfigProvider?: (ctx?: {
    enterpriseId?: string;
    sourceSystem?: string;
  }) => Promise<import("../llm/types.js").LLMConfig>;
  /**
   * Post-turn compaction service. When undefined, the server constructs a
   * DefaultCompactionService from the same runtime LLM configuration used by
   * the conversation. Pass `null` to explicitly disable it.
   */
  compactionService?: CompactionService | null;
}

interface OptionalLlmIntegration {
  router?: SkillRouter;
  summarizer?: WorkflowSummarizer;
  loopLLMClient?: LoopLLMClient;
}

function parseIdleSessionMs(raw: string | undefined): number | undefined {
  if (raw == null || raw === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
}

function adaptLoopLLMClient(client: SkillRouterClient): LoopLLMClient {
  return {
    async chat(messages, tools) {
      const adaptedTools: ToolDefinition[] = tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.function.name,
          description: tool.function.description ?? "",
          parameters: tool.function.parameters,
        },
      }));
      const response = await client.chat(messages, adaptedTools);
      return {
        content: response.content,
        // Pass through reasoning_content so DeepSeek thinking-mode (and other
        // reasoning models) can round-trip it across loop iterations.
        reasoning_content: (response as { reasoning_content?: string | null })
          .reasoning_content,
        tool_calls: response.tool_calls,
        finish_reason: response.finish_reason ?? "stop",
      };
    },
  };
}

function buildOptionalLlmIntegration(
  env: Record<string, string | undefined>
): OptionalLlmIntegration {
  const flag = (env.RAINBOND_SKILL_ROUTER || "").trim().toLowerCase();
  if (flag !== "llm") {
    return {};
  }

  let llmConfig;
  try {
    llmConfig = getLLMConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[skill-router] disabled: cannot load LLM config (${message})`);
    return {};
  }

  const llmClient: SkillRouterClient =
    llmConfig.provider === "anthropic"
      ? new CustomAnthropicClient(llmConfig)
      : new OpenAIClient(llmConfig);

  console.log(
    `[skill-router] enabled with provider=${llmConfig.provider} model=${llmConfig.model}`
  );
  console.log(
    `[skill-summarizer] enabled (shares LLM client with skill-router)`
  );

  return {
    router: createSkillRouter({ llmClient }),
    summarizer: createSkillSummarizer({ llmClient }),
    loopLLMClient: adaptLoopLLMClient(llmClient),
  };
}

function json(
  response: ServerResponse,
  statusCode: number,
  payload: unknown
): void {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

async function readJsonBody(request: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return {};
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

function parseBearerToken(
  authHeader: string | string[] | undefined
): string | null {
  if (!authHeader) {
    return null;
  }
  const value = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const match = value.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function isEnterpriseAdmin(actor: RequestActor): boolean {
  return Array.isArray(actor.roles) && actor.roles.includes("enterprise_admin");
}

export function createOptionalKubernetesQueryClient(input: {
  delegate: RainbondQueryToolClient;
  actor: RequestActor;
  runId?: string;
  getRuntime: () => {
    credentialProvider: KubeCredentialProvider;
    licenseService: KubernetesLicenseService;
  };
}): RainbondQueryToolClient {
  try {
    const { credentialProvider, licenseService } = input.getRuntime();
    const operationService = new KubeOperationService({ credentialProvider });
    const kubeClient = createKubernetesToolClient({
      delegate: input.delegate,
      actor: input.actor,
      operationService,
      runId: input.runId,
      licenseAuthorizer: licenseService,
    });
    return isInternalFeishuActor(input.actor)
      ? createFeishuScopedToolClient({ delegate: kubeClient, actor: input.actor })
      : kubeClient;
  } catch (error) {
    console.warn("[mcp-catalog] Kubernetes runtime unavailable", {
      phase: "kubernetes_runtime",
      errorCode: classifyMcpError(
        error instanceof Error ? error.message : ""
      ),
      sourceSystem: input.actor.sourceSystem || "unknown",
      enterpriseAdmin: isEnterpriseAdmin(input.actor),
    });
    return isInternalFeishuActor(input.actor)
      ? createFeishuScopedToolClient({
          delegate: input.delegate,
          actor: input.actor,
        })
      : input.delegate;
  }
}

function requireEnterpriseAdmin(actor: RequestActor): void {
  if (!isEnterpriseAdmin(actor)) {
    const error = new Error("Only enterprise administrators can manage Kubernetes credentials") as Error & {
      statusCode?: number;
      code?: string;
    };
    error.statusCode = 403;
    error.code = "permission_denied";
    throw error;
  }
}

function httpRequestError(statusCode: number, code: string, message: string): Error {
  const error = new Error(message) as Error & { statusCode?: number; code?: string };
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

async function readFeishuJsonRequest(request: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const body = await readJsonBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("invalid_shape");
    }
    return body as Record<string, unknown>;
  } catch {
    throw httpRequestError(400, "invalid_request", "Request body must be a JSON object");
  }
}

/**
 * Assemble the post-turn compaction service.
 *
 * Resolution order:
 *   1. options.compactionService === null  → explicit disable (return null)
 *   2. options.compactionService provided → forward as-is (test/embed override)
 *   3. options.llmClient === null         → no client → cannot compact (null)
 *   4. options.llmClient provided         → wrap as DefaultCompactionService
 *   5. otherwise                          → resolve the client per session from
 *      the same Console-backed LLM provider used by the main executor
 *
 * Returning null is acceptable — the controller skips compaction when its
 * compactionService dep is undefined. Without this builder, production
 * never wired compactionService at all (case 2 in the smoke spec was
 * silently dead).
 */
function buildCompactionService(
  options: CreateCopilotApiServerOptions,
  sessionStore: SessionStore,
  publisher: PersistedEventPublisher,
  llmConfigProvider: (ctx?: {
    enterpriseId?: string;
    sourceSystem?: string;
  }) => Promise<LLMConfig>,
  sequenceAllocator: BlockEventSequenceAllocator
): CompactionService | null {
  if (options.compactionService === null) {
    return null;
  }
  if (options.compactionService) {
    return options.compactionService;
  }
  if (options.llmClient === null) {
    return null;
  }
  // Compaction sends a large non-streaming request. Keep the provider/model/
  // credentials identical to the main conversation while allowing a longer
  // request timeout than the streaming time-to-first-byte budget.
  const overrideRaw = (options.env || process.env)
    ?.COPILOT_COMPACT_REQUEST_TIMEOUT_MS;
  const parsedOverride = Number(overrideRaw);
  const compactTimeoutMs =
    Number.isFinite(parsedOverride) && parsedOverride > 0
      ? parsedOverride
      : 120_000;
  const clientResolver = createServerChatClientResolver({
    ...(options.llmClient !== undefined
      ? { llmClient: options.llmClient }
      : {
          llmConfigProvider: async (ctx) => ({
            ...(await llmConfigProvider(ctx)),
            requestTimeoutMs: compactTimeoutMs,
          }),
        }),
  });
  // F10 — pass publishTrace through so DefaultCompactionService.publish
  // actually emits compaction.started / compaction.completed via the same
  // SSE broker the executor uses. Without this, mysql still gets the
  // compaction state write but every browser SSE consumer is blind.
  const publishTrace = createTracePublisher(
    publisher,
    async (sessionId, tenantId) => {
      const session = await sessionStore.getById(sessionId, tenantId);
      return session?.latestRunId ?? null;
    },
    (runId, tenantId) => sequenceAllocator.next(runId, tenantId)
  );
  return new DefaultCompactionService({
    resolveLlmClient: (context) =>
      clientResolver.resolve({
        enterpriseId: context.enterpriseId,
        sourceSystem: context.sourceSystem,
      }),
    publishTrace,
  });
}

function createStores(config: ServerConfig): CopilotStores {
  const created = createStoresFromFactory({
    mode: config.storeMode,
    dataDir: config.dataDir,
  });
  return {
    sessionStore: created.sessionStore,
    runStore: created.runStore,
    approvalStore: created.approvalStore,
    approvalPolicyStore: created.approvalPolicyStore,
    eventStore: created.eventStore,
    operationRecordStore: created.operationRecordStore,
    kubeCredentialStore: created.kubeCredentialStore,
    scheduledTaskStore: created.scheduledTaskStore,
    feishuStore: created.feishuStore,
    feishuRuntimeConfigStore: created.feishuRuntimeConfigStore,
    txRunner: created.txRunner,
    cleanup: created.cleanup,
  };
}

function formatSseEvent(event: unknown): string {
  const payload = event as { type: string };
  return `event: ${payload.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function isTerminalCopilotEvent(event: any): boolean {
  return (
    event &&
    event.type === "run.status" &&
    event.data &&
    ["done", "error", "cancelled"].includes(event.data.status)
  );
}

export function isScheduledTaskUpdateMethod(method?: string): boolean {
  return method === "PUT" || method === "PATCH";
}

function readSessionRegionName(
  session: { context?: Record<string, unknown> } | null | undefined
): string | undefined {
  if (!session || !session.context) {
    return undefined;
  }
  if (typeof session.context.regionName === "string") {
    return session.context.regionName;
  }
  if (typeof session.context.region_name === "string") {
    return session.context.region_name;
  }
  return undefined;
}

export function buildMcpSessionHeaders(input: {
  actor: {
    tenantId: string;
    userId?: string;
    sourceSystem?: string;
    authMode?: RequestActor["authMode"];
    tenantName?: string;
    regionName?: string;
  };
  session: {
    teamName?: string;
    context?: Record<string, unknown>;
  };
  credentials: {
    authorization?: string;
    cookie?: string;
  };
}): {
  authorization?: string;
  cookie?: string;
  teamName?: string;
  regionName?: string;
} {
  if (isInternalFeishuActor(input.actor)) {
    return { ...input.credentials };
  }
  return {
    ...input.credentials,
    teamName:
      input.session.teamName ||
      input.actor.tenantName ||
      input.actor.tenantId,
    regionName:
      readSessionRegionName(input.session) || input.actor.regionName,
  };
}

function readContextValue(
  context: Record<string, unknown> | undefined,
  ...keys: string[]
): string {
  if (!context) return "";
  for (const key of keys) {
    const value = context[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

export function taskEventTypeFromCopilotEvent(event: {
  type: string;
  data?: Record<string, unknown>;
}): string | null {
  const data = event.data || {};
  if (event.type === "run.status") {
    const status = readContextValue(data, "status");
    if (status === "done" || status === "completed") return "task_run.completed";
    if (status === "error" || status === "failed") return "task_run.failed";
    if (status === "cancelled") return "task_run.cancelled";
    if (status === "waiting_approval") return null;
    return "ai.step.started";
  }
  if (event.type === "chat.trace") {
    const output = data.output as { isError?: unknown } | undefined;
    if (!Object.prototype.hasOwnProperty.call(data, "output")) {
      return "tool.started";
    }
    return output?.isError ? "tool.failed" : "tool.finished";
  }
  if (event.type === "approval.requested") return "approval.requested";
  if (event.type === "approval.resolved") return "approval.resolved";
  if (event.type === "chat.message") return "ai.step.finished";
  if (event.type === "chat.message.completed") return "ai.step.finished";
  if (event.type === "run.error") return "task_run.failed";
  return null;
}

export function summarizeTaskEventData(event: {
  type: string;
  sequence: number;
  timestamp: string;
  data?: Record<string, unknown>;
}): Record<string, unknown> {
  const data = event.data || {};
  const output = data.output as
    | { isError?: unknown; structuredContent?: unknown; content?: unknown }
    | undefined;
  return {
    copilot_event_type: event.type,
    copilot_sequence: event.sequence,
    timestamp: event.timestamp,
    tool_name: readContextValue(data, "tool_name", "toolName"),
    tool_call_id: readContextValue(data, "tool_call_id", "toolCallId"),
    approval_id: readContextValue(data, "approval_id"),
    status: readContextValue(data, "status"),
    decision: readContextValue(data, "decision"),
    comment: readContextValue(data, "comment"),
    approval_mode: readContextValue(data, "approval_mode"),
    auto_approval_eligible: data.auto_approval_eligible === true,
    auto_approved: data.auto_approved === true,
    description: readContextValue(data, "description", "message", "content"),
    input_summary:
      data.input && typeof data.input === "object" ? data.input : undefined,
    output_summary:
      output && typeof output === "object"
        ? {
            isError: !!output.isError,
            structuredContent: output.structuredContent,
            content: output.content,
          }
        : undefined,
  };
}

export function taskRunResultSummaryFromMirroredEvent(
  eventType: string,
  eventData: Record<string, unknown>
): string | null {
  if (eventType !== "ai.step.finished") return null;
  const copilotEventType = readContextValue(eventData, "copilot_event_type");
  if (
    copilotEventType !== "chat.message" &&
    copilotEventType !== "chat.message.completed"
  ) {
    return null;
  }
  const description = readContextValue(eventData, "description");
  return description || null;
}

function normalizeTaskEventText(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

export function shouldSkipMirroredTaskEvent(
  existingEvents: ScheduledTaskRunEventRecord[],
  eventType: string,
  eventData: Record<string, unknown>
): boolean {
  if (eventType === "approval.requested" || eventType === "approval.resolved") {
    const approvalId = normalizeTaskEventText(eventData.approval_id);
    if (!approvalId) return false;
    const status = normalizeTaskEventText(eventData.status || eventData.decision);
    return existingEvents.some((event) => {
      const data = event.eventData || {};
      if (event.eventType !== eventType) return false;
      if (normalizeTaskEventText(data.approval_id) !== approvalId) return false;
      if (eventType === "approval.resolved") {
        return normalizeTaskEventText(data.status || data.decision) === status;
      }
      return true;
    });
  }

  if (eventType === "ai.step.finished") {
    const description = normalizeTaskEventText(eventData.description);
    if (!description) return false;
    return existingEvents.some(
      (event) =>
        event.eventType === eventType &&
        normalizeTaskEventText(event.eventData?.description) === description
    );
  }

  return false;
}

export function createCopilotApiServer(
  options: CreateCopilotApiServerOptions = {}
): http.Server {
  const config = {
    ...createServerConfig(options.env),
    ...options.config,
  };
  if (
    options.enableFeishuClientLifecycle &&
    config.feishu.enabled &&
    config.storeMode !== "mysql" &&
    config.storeMode !== "file+mysql"
  ) {
    throw new Error(
      "Feishu runtime requires COPILOT_STORE_MODE=mysql or file+mysql"
    );
  }
  const stores = createStores(config);
  const credentialEncryptionStatusService =
    new CredentialEncryptionStatusService({
      env: options.env || process.env,
      kubeCredentialStore: stores.kubeCredentialStore,
      feishuRuntimeConfigStore: stores.feishuRuntimeConfigStore,
    });
  const lazySecretCrypto: KubeSecretCrypto = {
    encrypt(value) {
      return createKubeSecretCrypto(options.env || process.env).encrypt(value);
    },
    decrypt(value) {
      return createKubeSecretCrypto(options.env || process.env).decrypt(value);
    },
  };
  let applyFeishuRuntimeConfig = async (next: ServerConfig["feishu"]) => {
    Object.assign(config.feishu, next);
  };
  let approvalActionPreflight: ApprovalActionPreflight = async () => {
    throw new Error("feishu_approval_preflight_not_ready");
  };
  let activeFeishuEnterpriseId: string | undefined;
  let activeFeishuConfigRevision = 0;
  let hasAppliedFeishuRuntime = false;
  const feishuRuntimeConfigService = new FeishuRuntimeConfigService({
    store: stores.feishuRuntimeConfigStore,
    crypto: lazySecretCrypto,
    defaults: { ...config.feishu },
    hasActiveBindings: async (enterpriseId) =>
      (await stores.feishuStore.listEnterpriseBindings(enterpriseId)).some(
        (binding) => binding.status === "active"
      ),
    resetBindings: async (enterpriseId) => {
      await stores.feishuStore.disableEnterpriseBindings(
        enterpriseId,
        new Date().toISOString()
      );
    },
    onChanged: async (next, record) => {
      try {
        await applyFeishuRuntimeConfig(next);
        activeFeishuEnterpriseId = record.enterpriseId;
        activeFeishuConfigRevision = record.configRevision;
      } catch {
        // Persistence and connection state are separate. The revision poller
        // retries this configuration without leaking SDK or credential errors.
        console.warn("[feishu] saved runtime configuration could not be applied");
      }
    },
  });
  const feishuClientRuntime = options.enableFeishuClientLifecycle
    ? new FeishuClientRuntime({
        config: config.feishu,
        store: stores.feishuStore,
        approvalActionPreflight: (input) => approvalActionPreflight(input),
        ...(options.feishuSdkFactory
          ? { sdkFactory: options.feishuSdkFactory }
          : {}),
      })
    : undefined;
  let resolveFeishuEmployee: (actor: RequestActor, userId: string) => Promise<{
    userId: string;
    username: string;
    enterpriseId: string;
    roles: string[];
  } | null> = async () => null;
  const feishuBindingService =
    options.feishuBindingService ??
    new BindingService({
      store: stores.feishuStore,
      config: config.feishu,
      resolveEmployee: (actor, userId) => resolveFeishuEmployee(actor, userId),
      ...(feishuClientRuntime
        ? { connectionStatus: () => feishuClientRuntime.getStatus() }
        : {}),
    });
  const telemetryConfigured = !!(config.telemetryEnabled && config.telemetryEndpoint);
  const telemetryInstallId = telemetryConfigured
    ? resolveInstallIdSync({
        explicitInstallId: config.telemetryInstallId,
        dataDir: config.dataDir,
      })
    : config.telemetryInstallId;
  const telemetry = createTelemetryClient({
    enabled: telemetryConfigured,
    endpoint: config.telemetryEndpoint,
    channel: config.telemetryChannel,
    installId: telemetryInstallId,
  });
  if (telemetryConfigured) {
    const flushTimer = setInterval(() => {
      void telemetry.flush().catch(() => {});
    }, 30000);
    stores.cleanup.push(() => {
      clearInterval(flushTimer);
      return telemetry.close();
    });
  }
  // P0-3 step 1: process-singleton abort registry. Must be initialized
  // before the controller (which calls getRunAbortRegistry() in abortRun).
  initRunAbortRegistry(stores.runStore);
  // P0-3 step 6: recovery cron. Sweeps stale aborts (run-MUST run the
  // truncation protocol, not just a status flip) and stale soft-deletes
  // every 5 minutes. Disabled via env for tests / one-shot scripts.
  const cronEnv = options.env || process.env;
  if (cronEnv.COPILOT_DISABLE_RECOVERY_CRON !== "1") {
    const recoveryDeps = {
      sessionStore: stores.sessionStore,
      runStore: stores.runStore,
      approvalStore: stores.approvalStore,
      approvalPolicyStore: stores.approvalPolicyStore,
      eventStore: stores.eventStore,
    };
    // Immediately reap runs orphaned by the previous process's exit (crash /
    // OOM / deploy). Without this the session that owned the dead run stays
    // 409-locked until the interval cron's first tick (~5 min) plus its
    // 10-15 min staleness window. Fire-and-forget so a cold MySQL can't
    // delay or fail server startup — the interval cron is the backstop.
    void runStartupRecovery(recoveryDeps);
    const stop = startRecoveryCron(recoveryDeps, {
      idleSessionMs: parseIdleSessionMs(cronEnv.COPILOT_IDLE_SESSION_MS),
    });
    stores.cleanup.push(stop);
  }
  const broker = createSseBroker(stores.eventStore);
  const sequenceAllocator = new BlockEventSequenceAllocator(stores.eventStore);
  const operationProjector = new OperationLogProjector(
    stores.operationRecordStore
  );
  const rainskillsAuditClient = new RainSkillsAuditClient({
    consoleBaseUrl: config.consoleBaseUrl,
  });
  const rainskillsAuditImporter = new RainSkillsAuditImporter(
    stores.operationRecordStore,
    rainskillsAuditClient
  );
  stores.cleanup.push(() => rainskillsAuditImporter.stop());
  const feishuCardProjector = options.enableFeishuClientLifecycle
    ? new FeishuCardProjector({
        store: stores.feishuStore,
        cardUpdateIntervalMs: config.feishu.cardUpdateIntervalMs,
        deferNonTerminal: true,
      })
    : undefined;
  const eventPublisher = new PersistedEventPublisher(
    broker,
    telemetry,
    async (event) => {
      const session = await stores.sessionStore.getById(
        event.sessionId,
        event.tenantId
      );
      return session?.context || {};
    },
    sequenceAllocator,
    async (event) =>
      stores.runStore.getById(event.runId, event.tenantId),
    operationProjector,
    async (event) => {
      await projectFeishuEventSafely(feishuCardProjector, event);
      const session = await stores.sessionStore.getById(
        event.sessionId,
        event.tenantId
      );
      const context = session?.context || {};
      const taskRunId = readContextValue(context, "task_run_id", "taskRunId");
      if (!taskRunId) return;
      const eventType = taskEventTypeFromCopilotEvent({
        type: event.type,
        data: event.data as Record<string, unknown> | undefined,
      });
      if (!eventType) return;
      const eventData = summarizeTaskEventData({
        type: event.type,
        sequence: event.sequence,
        timestamp: event.timestamp,
        data: event.data as Record<string, unknown> | undefined,
      });
      const existingEvents = await stores.scheduledTaskStore.listRunEvents(
        event.tenantId,
        taskRunId
      );
      if (shouldSkipMirroredTaskEvent(existingEvents, eventType, eventData)) {
        return;
      }
      await stores.scheduledTaskStore.appendRunEvent({
        tenantId: event.tenantId,
        taskRunId,
        eventType,
        eventData,
      });
      const taskRun = await stores.scheduledTaskStore.getRun(
        event.tenantId,
        taskRunId
      );
      if (!taskRun) return;
      const now = new Date().toISOString();
      const resultSummary = taskRunResultSummaryFromMirroredEvent(
        eventType,
        eventData
      );
      if (resultSummary) {
        await stores.scheduledTaskStore.updateRun({
          ...taskRun,
          resultSummary,
          updatedAt: now,
        });
      } else if (eventType === "approval.requested") {
        await stores.scheduledTaskStore.updateRun({
          ...taskRun,
          status: "waiting_approval",
          updatedAt: now,
        });
      } else if (eventType === "task_run.completed") {
        await stores.scheduledTaskStore.updateRun({
          ...taskRun,
          status: "completed",
          finishedAt: now,
          resultSummary:
            readContextValue(event.data as Record<string, unknown>, "content") ||
            taskRun.resultSummary,
          updatedAt: now,
        });
      } else if (eventType === "task_run.failed") {
        await stores.scheduledTaskStore.updateRun({
          ...taskRun,
          status: "failed",
          finishedAt: now,
          errorMessage:
            readContextValue(event.data as Record<string, unknown>, "message") ||
            taskRun.errorMessage,
          updatedAt: now,
        });
      } else if (eventType === "task_run.cancelled") {
        await stores.scheduledTaskStore.updateRun({
          ...taskRun,
          status: "cancelled",
          finishedAt: now,
          updatedAt: now,
        });
      }
    }
  );
  const llmConfigProvider =
    options.llmConfigProvider ??
    createConsoleLlmConfigProvider({
      consoleBaseUrl: config.consoleBaseUrl,
      cacheTtlMs: config.llmConfigCacheTtlMs,
      resolveCacheTtlMs: async (ctx) =>
        ctx?.sourceSystem === "feishu" && ctx.enterpriseId
          ? feishuRuntimeConfigService.getIdentitySnapshotTtlMs(ctx.enterpriseId)
          : undefined,
      fallback: getLLMConfig,
    });
  const compactionService = buildCompactionService(
    options,
    stores.sessionStore,
    eventPublisher,
    llmConfigProvider,
    sequenceAllocator
  );
  const llmIntegration = buildOptionalLlmIntegration(
    options.env || process.env
  );
  const runtimeEnv = options.env || process.env;
  const kubeRuntimes = new Map<
    string,
    {
      credentialProvider: KubeCredentialProvider;
      licenseService: KubernetesLicenseService;
    }
  >();
  const getKubeRuntime = (actor: RequestActor) => {
    const useFileCredential =
      !isInternalFeishuActor(actor) && Boolean(runtimeEnv.RAINBOND_AGENT_KUBECONFIG);
    const cacheKey = [
      actor.tenantId,
      actor.enterpriseId || "",
      useFileCredential ? "file" : "db",
    ].join(":");
    const existing = kubeRuntimes.get(cacheKey);
    if (existing) return existing;
    const credentialProvider: KubeCredentialProvider = useFileCredential
      ? new FileKubeCredentialProvider({
          kubeconfigPath: runtimeEnv.RAINBOND_AGENT_KUBECONFIG,
          contextPrefix: runtimeEnv.RAINBOND_AGENT_KUBE_CONTEXT_PREFIX,
        })
      : new DBKubeCredentialProvider({
          tenantId: actor.tenantId,
          enterpriseId: actor.enterpriseId,
          store: stores.kubeCredentialStore,
          crypto: createKubeSecretCrypto(runtimeEnv),
          requiredProfile: "ops",
        });
    const runtime = {
      credentialProvider,
      licenseService: new KubernetesLicenseService({
        credentialProvider,
        enterpriseId: actor.enterpriseId,
      }),
    };
    kubeRuntimes.set(cacheKey, runtime);
    return runtime;
  };
  const baseSkillRouter = options.skillRouter || llmIntegration.router;
  const skillRouter = baseSkillRouter
    ? createLicenseAwareSkillRouter({
        delegate: baseSkillRouter,
        registry: getRegisteredSkills,
        canUseKubernetes: async (actor) =>
          getKubeRuntime(actor).licenseService.hasAnyLicensedContext(),
      })
    : undefined;
  const workflowSummarizer =
    options.workflowSummarizer || llmIntegration.summarizer;
  const loopLLMClient =
    options.loopLLMClient || llmIntegration.loopLLMClient;
  const authSubjectResolver =
    options.authSubjectResolver ||
    new AuthSubjectResolver(
      new RainbondMcpClient({
        baseUrl: config.consoleBaseUrl,
      })
    );
  const envServiceMcpCredentials: ServiceMcpCredentials = {
    authorization:
      (options.env || process.env).COPILOT_SERVICE_AUTHORIZATION ||
      (options.env || process.env).RAINBOND_AGENT_SERVICE_AUTHORIZATION ||
      "",
    cookie:
      (options.env || process.env).COPILOT_SERVICE_COOKIE ||
      (options.env || process.env).RAINBOND_AGENT_SERVICE_COOKIE ||
      "",
  };
  const isScheduledTaskActor = (actor: { sourceSystem?: string }) =>
    actor.sourceSystem === "scheduled_task" ||
    actor.sourceSystem === "scheduled_task_test";
  const consoleServiceMcpCredentialProvider =
    createConsoleServiceMcpCredentialProvider({
      consoleBaseUrl: config.consoleBaseUrl,
    });
  const resolveServiceMcpCredentials = async (actor?: {
    enterpriseId?: string;
  }): Promise<ServiceMcpCredentials | null> => {
    const generated = await consoleServiceMcpCredentialProvider({
      enterpriseId: actor?.enterpriseId,
    });
    if (generated) return generated;
    if (envServiceMcpCredentials.authorization && envServiceMcpCredentials.cookie) {
      return envServiceMcpCredentials;
    }
    return null;
  };
  const consoleAgentServiceMcpCredentialProvider =
    createConsoleAgentServiceMcpCredentialProvider({
      consoleBaseUrl: config.consoleBaseUrl,
    });
  const resolveFeishuDelegationCredentials = async (actor?: {
    enterpriseId?: string;
    forceRefresh?: boolean;
  }): Promise<ServiceMcpCredentials | null> => {
    const generated = await consoleAgentServiceMcpCredentialProvider({
      enterpriseId: actor?.enterpriseId,
      forceRefresh: actor?.forceRefresh,
    });
    if (generated) return generated;
    if (envServiceMcpCredentials.authorization && envServiceMcpCredentials.cookie) {
      return envServiceMcpCredentials;
    }
    return null;
  };
  const consoleDelegatedMcpCredentialProvider =
    createConsoleDelegatedMcpCredentialProvider({
      consoleBaseUrl: config.consoleBaseUrl,
      callerCredentialsProvider: resolveFeishuDelegationCredentials,
    });
  const consoleGroupDelegatedMcpCredentialProvider =
    createConsoleGroupDelegatedMcpCredentialProvider({
      consoleBaseUrl: config.consoleBaseUrl,
      callerCredentialsProvider: resolveFeishuDelegationCredentials,
    });
  resolveFeishuEmployee = async (actor, userId) => {
    if (!actor.enterpriseId) return null;
    const credentials = await resolveFeishuDelegationCredentials({ enterpriseId: actor.enterpriseId });
    if (!credentials) return null;
    try {
      const response = await fetch(
        `${config.consoleBaseUrl.replace(/\/$/, "")}/console/internal/agent-feishu/identity`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: credentials.authorization,
            Cookie: credentials.cookie,
          },
          body: JSON.stringify({ enterprise_id: actor.enterpriseId, user_id: userId }),
        }
      );
      if (!response.ok) return null;
      const payload = (await response.json()) as { data?: { bean?: Record<string, unknown> } };
      const bean = payload.data?.bean;
      if (!bean || String(bean.enterprise_id || "") !== actor.enterpriseId || bean.is_active !== true) return null;
      const resolvedUserId = String(bean.user_id || "");
      const username = String(bean.username || resolvedUserId);
      const roles = Array.isArray(bean.roles)
        ? bean.roles.filter((role): role is string => typeof role === "string")
        : [];
      return resolvedUserId ? { userId: resolvedUserId, username, enterpriseId: actor.enterpriseId, roles } : null;
    } catch {
      return null;
    }
  };
  const feishuGroupAuthorizationService = new GroupAuthorizationService({
    store: stores.feishuStore,
    resolveEmployee: async (actor, userId) => {
      const identity = await resolveFeishuEmployee(actor, userId);
      return identity ? { userId: identity.userId, enterpriseId: identity.enterpriseId } : null;
    },
  });
  approvalActionPreflight = async (input) => {
    const validation = await validateFeishuApprovalAction({
      store: stores.feishuStore,
      approvalStore: stores.approvalStore,
      groupAuthorizationService: feishuGroupAuthorizationService,
      input,
      now: new Date(),
    });
    return validation.ok
      ? { allowed: true }
      : { allowed: false, code: validation.code };
  };
  const scheduledTaskNotificationReadiness = async (input: {
    enterpriseId: string;
    groupPolicyId?: string;
    chatId?: string;
  }) => {
    const runtimeConfig =
      await feishuRuntimeConfigService.getRuntimeConfig(input.enterpriseId);
    if (!runtimeConfig) {
      return {
        notification_ready: false,
        notification_reason: "feishu_not_configured",
      };
    }
    if (!runtimeConfig.enabled) {
      return {
        notification_ready: false,
        notification_reason: "feishu_disabled",
      };
    }
    if (!runtimeConfig.appId || !runtimeConfig.appSecret) {
      return {
        notification_ready: false,
        notification_reason: "feishu_not_configured",
      };
    }
    return feishuGroupAuthorizationService.getNotificationReadiness(
      input.enterpriseId,
      input.groupPolicyId && input.chatId
        ? { policyId: input.groupPolicyId, chatId: input.chatId }
        : undefined
    );
  };
  const scheduledTaskNotifier = new ScheduledTaskFeishuNotifier({
    scheduledTaskStore: stores.scheduledTaskStore,
    feishuStore: stores.feishuStore,
    resolveReadiness: scheduledTaskNotificationReadiness,
  });
  const resolveMcpHeaders = async (
    actor: {
      authorization?: string;
      cookie?: string;
      sourceSystem?: string;
      enterpriseId?: string;
      authMode?: RequestActor["authMode"];
      userId?: string;
      groupDelegation?: RequestActor["groupDelegation"];
    },
    forceRefresh = false
  ) => {
    if (isInternalFeishuActor(actor)) {
      if (actor.groupDelegation) {
        return requireFeishuMcpCredentials(
          actor,
          await consoleGroupDelegatedMcpCredentialProvider({
            enterpriseId: actor.enterpriseId,
            userId: actor.userId,
            groupDelegation: actor.groupDelegation,
            forceRefresh,
          })
        );
      }
      return requireFeishuMcpCredentials(
        actor,
        await consoleDelegatedMcpCredentialProvider({
          enterpriseId: actor.enterpriseId,
          userId: actor.userId,
          forceRefresh,
        })
      );
    }
    if (actor.authorization || actor.cookie) {
      return {
        authorization: actor.authorization,
        cookie: actor.cookie,
      };
    }
    if (isScheduledTaskActor(actor)) {
      const serviceCredentials = await resolveServiceMcpCredentials(actor);
      if (serviceCredentials) return serviceCredentials;
    }
    throw new Error(
      "Authorization or Cookie is required for Rainbond MCP actions"
    );
  };
  const createInitializedMcpClient = async ({
    actor,
    sessionId,
  }: {
    actor: any;
    sessionId: string;
  }) => {
    const session = await stores.sessionStore.getById(
      sessionId,
      actor.tenantId
    );

    if (!session || !isSessionOwnedByActor(session, actor)) {
      throw new Error("Session not found");
    }

    const mcpHeaders = await resolveMcpHeaders(actor);

    const scopedHeaders = (credentials: {
      authorization?: string;
      cookie?: string;
    }) => buildMcpSessionHeaders({ actor, session, credentials });
    const client = new RainbondMcpClient({
      baseUrl: config.consoleBaseUrl,
      ...(isInternalFeishuActor(actor)
        ? {
            refreshHeaders: async () =>
              scopedHeaders(await resolveMcpHeaders(actor, true)),
          }
        : {}),
    });
    await client.initialize(scopedHeaders(mcpHeaders));

    return { client, session };
  };
  const defaultMcpClientFactory = async ({
    actor,
    sessionId,
  }: FactoryParams) => {
    const { client } = await createInitializedMcpClient({ actor, sessionId });
    return client;
  };
  const unavailableRainbondMcpClient = (
    code: string,
    message: string
  ): RainbondQueryToolClient =>
    ({
      async listTools() {
        return [];
      },
      async getAvailability() {
        return {
          consoleMcp: {
            status: "unavailable" as const,
            errorCode: code,
          },
        };
      },
      async callTool() {
        return {
          isError: true,
          structuredContent: {
            error: { code, message },
          },
          content: [
            {
              type: "text",
              text: message,
            },
          ],
        };
      },
    }) as RainbondQueryToolClient;
  const defaultQueryToolClientFactory = async ({
    actor,
    sessionId,
    runId,
  }: FactoryParams) => {
    let client: RainbondQueryToolClient;
    try {
      client = await defaultMcpClientFactory({ actor, sessionId });
    } catch (error) {
      console.warn("[mcp-catalog] client initialization unavailable", {
        errorCode: classifyMcpError(
          error instanceof Error ? error.message : ""
        ),
        sourceSystem: actor.sourceSystem || "unknown",
      });
      if (!isScheduledTaskActor(actor)) {
        if (!isInternalFeishuActor(actor) && !isEnterpriseAdmin(actor)) throw error;
        client = unavailableRainbondMcpClient(
          isInternalFeishuActor(actor)
            ? "feishu_credential_unavailable"
            : "console_mcp_unavailable",
          isInternalFeishuActor(actor)
            ? "feishu_credential_unavailable"
            : "console_mcp_unavailable"
        );
      } else {
        client = unavailableRainbondMcpClient(
          "scheduled_task_credential_unavailable",
          "Rainbond MCP credentials are unavailable for this scheduled task run."
        );
      }
    }
    return createOptionalKubernetesQueryClient({
      delegate: client,
      actor,
      runId,
      getRuntime: () => getKubeRuntime(actor),
    });
  };
  const runResumer = createRecoverableRunResumer();
  const controller = createCopilotController({
    sessionStore: stores.sessionStore,
    runStore: stores.runStore,
    approvalStore: stores.approvalStore,
    approvalPolicyStore: stores.approvalPolicyStore,
    eventStore: stores.eventStore,
    operationRecordStore: stores.operationRecordStore,
    scheduledTaskStore: stores.scheduledTaskStore,
    scheduledTaskNotificationReadiness,
    scheduledTaskNotifier,
    operationProjector,
    rainskillsAuditClient,
    rainskillsAuditImporter,
    txRunner: stores.txRunner,
    broker,
    eventPublisher,
    runResumer,
    enableRainbondAppAssistantWorkflow: true,
    skillRouter,
    workflowSummarizer,
    loopLLMClient,
    llmConfigProvider,
    // Tests can pass `null` to explicitly disable the in-loop LLM
    // executor; otherwise leave undefined so ServerLlmExecutor.getClient()
    // lazy-loads from getLLMConfig() the way production servers expect.
    ...(options.llmClient !== undefined ? { llmClient: options.llmClient } : {}),
    workflowToolClientFactory:
      options.workflowToolClientFactory ?? defaultMcpClientFactory,
    queryToolClientFactory:
      options.queryToolClientFactory ?? defaultQueryToolClientFactory,
    ...(compactionService !== null ? { compactionService } : {}),
    telemetry,
    telemetryHashSalt: config.telemetryHashSalt,
  });
  const feishuInboxWorker = options.enableFeishuClientLifecycle
    ? new FeishuInboxWorker({
        store: stores.feishuStore,
        controller,
        bindingService: feishuBindingService,
        approvalStore: stores.approvalStore,
        groupAuthorizationService: feishuGroupAuthorizationService,
        config: config.feishu,
      })
    : undefined;
  let feishuCardAdapter: FeishuCardKitAdapter | undefined;
  const feishuOutboxWorker =
    options.enableFeishuClientLifecycle && feishuClientRuntime
      ? new FeishuOutboxWorker({
          store: stores.feishuStore,
          config: config.feishu,
          adapter: () => {
            const client = feishuClientRuntime.getRestClient();
            if (!client) return undefined;
            feishuCardAdapter ??= new FeishuCardKitAdapter(client);
            return feishuCardAdapter;
          },
          onDelivered: async (record, deliveredAt) => {
            const tenantId = record.payload.tenant_id;
            const taskRunId = record.payload.scheduled_task_run_id;
            if (
              record.operation !== "send_card" ||
              typeof tenantId !== "string" ||
              typeof taskRunId !== "string"
            ) return;
            await stores.scheduledTaskStore.appendRunEvent({
              tenantId,
              taskRunId,
              eventType: "notification.sent",
              eventKey: `notification.delivery:${record.outboxId}:sent`,
              eventData: { delivered_at: deliveredAt },
            });
          },
          onExhausted: async (record, errorCode, failedAt) => {
            const tenantId = record.payload.tenant_id;
            const taskRunId = record.payload.scheduled_task_run_id;
            if (
              record.operation !== "send_card" ||
              typeof tenantId !== "string" ||
              typeof taskRunId !== "string"
            ) return;
            await stores.scheduledTaskStore.appendRunEvent({
              tenantId,
              taskRunId,
              eventType: "notification.failed",
              eventKey: `notification.delivery:${record.outboxId}:failed`,
              eventData: { reason: errorCode, failed_at: failedAt },
            });
          },
        })
      : undefined;
  const feishuCardRecoveryWorker =
    options.enableFeishuClientLifecycle && feishuCardProjector
      ? new FeishuCardRecoveryWorker({
          store: stores.feishuStore,
          eventStore: stores.eventStore,
          runStore: stores.runStore,
          sessionStore: stores.sessionStore,
          approvalStore: stores.approvalStore,
          projector: feishuCardProjector,
        })
      : undefined;
  applyFeishuRuntimeConfig = async (next: ServerConfig["feishu"]) => {
    feishuInboxWorker?.stop();
    feishuOutboxWorker?.stop();
    feishuCardRecoveryWorker?.stop();
    Object.assign(config.feishu, next);
    hasAppliedFeishuRuntime = true;
    feishuCardAdapter = undefined;
    if (feishuClientRuntime) {
      await feishuClientRuntime.reconfigure();
    }
    if (config.feishu.enabled) {
      feishuInboxWorker?.start();
      feishuOutboxWorker?.start();
      feishuCardRecoveryWorker?.start();
    }
  };
  const scheduledTaskCronDisabled =
    (options.env || process.env).COPILOT_DISABLE_SCHEDULED_TASK_CRON === "1";
  if (!scheduledTaskCronDisabled) {
    const intervalMsRaw = Number(
      (options.env || process.env).COPILOT_SCHEDULED_TASK_SCAN_INTERVAL_MS
    );
    const intervalMs =
      Number.isFinite(intervalMsRaw) && intervalMsRaw >= 10000
        ? intervalMsRaw
        : 60000;
    const timer = setInterval(() => {
      void controller
        .runDueScheduledTasks()
        .then(() => controller.recoverScheduledTaskNotifications())
        .catch((error: unknown) => {
          console.error("[scheduled-task] scan failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }, intervalMs);
    stores.cleanup.push(() => clearInterval(timer));
  }
  const server = http.createServer(async (request, response) => {
    if (!request.url) {
      json(response, 400, { error: { code: "bad_request", message: "Missing URL" } });
      return;
    }

    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);

    if (request.method === "GET" && url.pathname === "/healthz") {
      json(response, 200, { ok: true });
      return;
    }

    if (url.pathname.startsWith("/admin/skills/")) {
      const adminToken = (process.env.RAINAGENT_ADMIN_TOKEN || "").trim();
      let parsedBody: unknown = null;
      if (request.method === "POST") {
        try {
          parsedBody = await readJsonBody(request);
        } catch {
          parsedBody = null;
        }
      }
      const adminResult = await routeSkillAdmin({
        method: request.method || "GET",
        pathname: url.pathname,
        bearerToken: parseBearerToken(request.headers.authorization),
        body: parsedBody,
        adminToken: adminToken || null,
        reloadFn: (opts) => performSkillReload(opts),
        getCurrentFn: () => ({
          source: getCurrentSkillSource(),
          loadedAt: getSkillRegistryLoadedAt(),
        }),
      });
      if (adminResult.handled) {
        json(response, adminResult.status ?? 200, adminResult.payload);
        return;
      }
      // handled=false on /admin/skills/ means "endpoint disabled" — fall
      // through so the request gets a generic 404, indistinguishable from
      // any other unknown path.
    }

    let actor;
    try {
      actor = (
        await resolveRequestActor(
          {
            headers: request.headers,
          },
          authSubjectResolver
        )
      ).actor;
    } catch (error: any) {
      json(response, 401, {
        error: {
          code: "unauthorized",
          message: error.message,
        },
      });
      return;
    }

    try {
      if (
        url.pathname === "/api/v1/integrations/feishu/config/test" &&
        request.method === "POST"
      ) {
        requireEnterpriseAdmin(actor);
        const parsed = feishuConfigTestSchema.safeParse(
          await readJsonBody(request)
        );
        if (!parsed.success) {
          throw Object.assign(new Error("Invalid Feishu configuration"), {
            statusCode: 400,
            code: "invalid_feishu_config",
          });
        }
        const persisted = await feishuRuntimeConfigService.getRuntimeConfig(
          actor.enterpriseId!
        );
        const appSecret = parsed.data.app_secret?.trim() || persisted?.appSecret;
        if (!appSecret) {
          throw Object.assign(new Error("App Secret is required"), {
            statusCode: 400,
            code: "feishu_secret_required",
          });
        }
        try {
          const testConfig = {
            ...config.feishu,
            enabled: true,
            appId: parsed.data.app_id,
            appSecret,
          };
          const sdk = options.feishuSdkFactory
            ? options.feishuSdkFactory(testConfig)
            : createFeishuSdk(testConfig);
          const result = await sdk.client.auth.tenantAccessToken.internal({
            data: {
              app_id: parsed.data.app_id,
              app_secret: appSecret,
            },
          });
          if (result.code && result.code !== 0) throw new Error("invalid credentials");
        } catch {
          throw Object.assign(new Error("Feishu application verification failed"), {
            statusCode: 400,
            code: "feishu_config_test_failed",
          });
        }
        json(response, 200, { data: { ok: true } });
        return;
      }

      if (url.pathname === "/api/v1/integrations/feishu/config") {
        requireEnterpriseAdmin(actor);
        const enterpriseId = actor.enterpriseId!;
        if (request.method === "GET") {
          json(response, 200, {
            data: await feishuRuntimeConfigService.getPublicConfig(
              enterpriseId,
              actor.userId
            ),
          });
          return;
        }
        if (request.method === "PUT") {
          const body = await readJsonBody(request);
          json(response, 200, {
            data: await feishuRuntimeConfigService.update(
              enterpriseId,
              actor.userId,
              body
            ),
          });
          return;
        }
        if (request.method === "DELETE") {
          const expectedRevision = Number(
            url.searchParams.get("expected_revision")
          );
          if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
            throw Object.assign(new Error("expected_revision is required"), {
              statusCode: 400,
              code: "invalid_feishu_config",
            });
          }
          await feishuRuntimeConfigService.delete(
            enterpriseId,
            expectedRevision
          );
          activeFeishuEnterpriseId = undefined;
          activeFeishuConfigRevision = 0;
          await applyFeishuRuntimeConfig({
            ...config.feishu,
            enabled: false,
            appId: "",
            appSecret: "",
          });
          response.writeHead(204);
          response.end();
          return;
        }
        json(response, 405, {
          error: { code: "method_not_allowed", message: "Method not allowed" },
        });
        return;
      }

      if (url.pathname === "/api/v1/integrations/feishu/binding-codes" ||
          url.pathname === "/api/v1/integrations/feishu/binding-invitations") {
        if (request.method !== "POST") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        const body = await readFeishuJsonRequest(request);
        const keys = body && typeof body === "object" ? Object.keys(body) : [];
        if (keys.some((key) => key !== "user_id") ||
            (body?.user_id !== undefined && typeof body.user_id !== "string" && typeof body.user_id !== "number")) {
          json(response, 400, { error: { code: "invalid_request", message: "user_id is invalid" } });
          return;
        }
        json(response, 201, {
          data: await feishuBindingService.createBindingCode(
            actor,
            body?.user_id === undefined ? undefined : String(body.user_id)
          ),
        });
        return;
      }

      const feishuInvitationMatch = url.pathname.match(
        /^\/api\/v1\/integrations\/feishu\/binding-invitations\/([^/]+)$/
      );
      if (feishuInvitationMatch) {
        if (request.method !== "DELETE") {
          json(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
          return;
        }
        await feishuBindingService.revokeInvitation(actor, decodeURIComponent(feishuInvitationMatch[1]));
        response.writeHead(204);
        response.end();
        return;
      }

      if (url.pathname === "/api/v1/integrations/feishu/groups") {
        if (request.method !== "GET") {
          json(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
          return;
        }
        json(response, 200, { data: { items: await feishuGroupAuthorizationService.list(actor) } });
        return;
      }

      const feishuGroupMatch = url.pathname.match(
        /^\/api\/v1\/integrations\/feishu\/groups\/([^/]+)$/
      );
      const feishuGroupActionMatch = url.pathname.match(
        /^\/api\/v1\/integrations\/feishu\/groups\/([^/]+)\/(enable|members|disable)$/
      );
      if (feishuGroupActionMatch) {
        const action = feishuGroupActionMatch[2];
        if ((action === "members" && request.method !== "PUT") ||
            (action !== "members" && request.method !== "POST")) {
          json(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
          return;
        }
        const policyId = decodeURIComponent(feishuGroupActionMatch[1]);
        const body = await readFeishuJsonRequest(request);
        const policies = await feishuGroupAuthorizationService.list(actor);
        const current = policies.find((policy) => policy.policyId === policyId);
        if (!current) throw httpRequestError(404, "group_not_found", "Group not found");
        const submittedIds = body.user_ids;
        if (action !== "disable" && (!Array.isArray(submittedIds) ||
            submittedIds.some((item: unknown) => typeof item !== "string" && typeof item !== "number"))) {
          throw httpRequestError(400, "invalid_request", "user_ids is invalid");
        }
        const existingIds = current.members.map((member) => member.userId);
        const data = await feishuGroupAuthorizationService.configure(actor, policyId, {
          status: action === "disable" ? "disabled" : "active",
          memberUserIds: action === "disable" ? existingIds : (submittedIds as Array<string | number>).map(String),
          ...(typeof body.expires_at === "string" && body.expires_at ? { expiresAt: body.expires_at } : {}),
        });
        json(response, 200, { data });
        return;
      }
      if (feishuGroupMatch) {
        if (request.method === "DELETE") {
          const policyId = decodeURIComponent(feishuGroupMatch[1]);
          const policies = await feishuGroupAuthorizationService.list(actor);
          const current = policies.find((policy) => policy.policyId === policyId);
          if (!current) throw httpRequestError(404, "group_not_found", "Group not found");
          await feishuGroupAuthorizationService.configure(actor, policyId, {
            status: "revoked",
            memberUserIds: current.members.map((member) => member.userId),
          });
          response.writeHead(204);
          response.end();
          return;
        }
        if (request.method !== "PUT") {
          json(response, 405, { error: { code: "method_not_allowed", message: "Method not allowed" } });
          return;
        }
        const body = await readFeishuJsonRequest(request);
        if (typeof body.status !== "string" || !["active", "disabled", "revoked"].includes(body.status) ||
            !Array.isArray(body.member_user_ids) ||
            body.member_user_ids.some((item: unknown) => typeof item !== "string" && typeof item !== "number")) {
          json(response, 400, { error: { code: "invalid_request", message: "Group authorization is invalid" } });
          return;
        }
        const policyId = decodeURIComponent(feishuGroupMatch[1]);
        const data = await feishuGroupAuthorizationService.configure(actor, policyId, {
          status: body.status as "active" | "disabled" | "revoked",
          memberUserIds: body.member_user_ids.map(String),
          ...(typeof body.expires_at === "string" && body.expires_at ? { expiresAt: body.expires_at } : {}),
        });
        json(response, 200, { data });
        return;
      }

      if (url.pathname === "/api/v1/integrations/feishu/bindings") {
        if (request.method !== "GET") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        json(response, 200, {
          data: await feishuBindingService.getBindingOverview(actor),
        });
        return;
      }

      const feishuBindingMatch = url.pathname.match(
        /^\/api\/v1\/integrations\/feishu\/bindings\/([^/]+)$/
      );
      if (feishuBindingMatch) {
        if (request.method !== "DELETE") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        let bindingId = "";
        try {
          bindingId = decodeURIComponent(feishuBindingMatch[1]);
        } catch {
          // The service maps malformed IDs to its non-enumerating 404.
        }
        await feishuBindingService.unbind(actor, bindingId);
        response.writeHead(204);
        response.end();
        return;
      }

      if (url.pathname === "/api/v1/integrations/feishu/status") {
        if (request.method !== "GET") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        json(response, 200, {
          data: await feishuBindingService.getStatus(actor),
        });
        return;
      }

      if (url.pathname === "/api/v1/kubernetes/credentials") {
        requireEnterpriseAdmin(actor);
        if (request.method !== "GET") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        const items = await stores.kubeCredentialStore.list(actor.tenantId, {
          enterpriseId:
            url.searchParams.get("enterprise_id") || actor.enterpriseId || undefined,
          regionName: url.searchParams.get("region_name") || undefined,
          status: (url.searchParams.get("status") as any) || undefined,
          credentialProfile: url.searchParams.has("credential_profile")
            ? parseKubeCredentialProfile(url.searchParams.get("credential_profile"))
            : undefined,
        });
        json(response, 200, { items: items.map(kubeCredentialToSummary) });
        return;
      }

      if (
        url.pathname ===
        "/api/v1/kubernetes/credentials/encryption/status"
      ) {
        requireEnterpriseAdmin(actor);
        if (request.method !== "GET") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        json(response, 200, {
          data: await credentialEncryptionStatusService.getStatus({
            tenantId: actor.tenantId,
            enterpriseId: actor.enterpriseId || "",
          }),
        });
        return;
      }

      if (
        request.method === "POST" &&
        (url.pathname === "/api/v1/kubernetes/credentials/import" ||
          url.pathname === "/api/v1/kubernetes/credentials/bootstrap")
      ) {
        requireEnterpriseAdmin(actor);
        const body = await readJsonBody(request);
        await credentialEncryptionStatusService.requireReady({
          tenantId: actor.tenantId,
          enterpriseId: String(
            body.enterprise_id || body.enterpriseId || actor.enterpriseId || ""
          ),
        });
        const crypto = createKubeSecretCrypto(options.env || process.env);
        const source = parseKubeCredentialSource(
          url.pathname.endsWith("/bootstrap")
            ? (body.source || "bootstrap")
            : "manual_import"
        );
        const credentialProfile = parseKubeCredentialProfile(
          body.credential_profile || body.credentialProfile || "ops"
        );
        const items = await importKubeconfig({
          store: stores.kubeCredentialStore,
          crypto,
          data: {
            tenantId: actor.tenantId,
            enterpriseId:
              String(body.enterprise_id || body.enterpriseId || actor.enterpriseId || ""),
            regionName: String(body.region_name || body.regionName || ""),
            regionAlias:
              typeof body.region_alias === "string"
                ? body.region_alias
                : typeof body.regionAlias === "string"
                  ? body.regionAlias
                  : undefined,
            kubeconfig: String(body.kubeconfig || ""),
            source,
            actorUserId: actor.userId,
            credentialProfile,
          },
        });
        json(response, 200, { items });
        return;
      }

      if (
        request.method === "POST" &&
        url.pathname === "/api/v1/kubernetes/credentials/in-cluster"
      ) {
        requireEnterpriseAdmin(actor);
        const body = await readJsonBody(request);
        await credentialEncryptionStatusService.requireReady({
          tenantId: actor.tenantId,
          enterpriseId: String(body.enterprise_id || actor.enterpriseId || ""),
        });
        const crypto = createKubeSecretCrypto(options.env || process.env);
        const regionName = String(body.region_name || body.regionName || "in-cluster");
        const credentialProfile = parseKubeCredentialProfile(
          body.credential_profile || body.credentialProfile || "ops"
        );
        const requestedContextId = String(
          body.context_id || body.contextId ||
            (credentialProfile === "readonly"
              ? `${regionName}:readonly`
              : regionName)
        );
        if (
          credentialProfile === "readonly" &&
          requestedContextId !== `${regionName}:readonly`
        ) {
          throw new Error("readonly kube context must match region_name:readonly");
        }
        const kubeconfig = await buildInClusterKubeconfig({
          contextName: requestedContextId,
          clusterName: regionName,
          namespace:
            typeof body.namespace === "string" ? body.namespace : undefined,
        });
        const items = await importKubeconfig({
          store: stores.kubeCredentialStore,
          crypto,
          data: {
            tenantId: actor.tenantId,
            enterpriseId: String(body.enterprise_id || actor.enterpriseId || ""),
            regionName,
            regionAlias:
              typeof body.region_alias === "string"
                ? body.region_alias
                : typeof body.regionAlias === "string"
                  ? body.regionAlias
                  : undefined,
            kubeconfig,
            source: "in_cluster",
            actorUserId: actor.userId,
            credentialProfile,
          },
        });
        json(response, 200, { items });
        return;
      }

      const kubeCredentialMatch = url.pathname.match(
        /^\/api\/v1\/kubernetes\/credentials\/([^/]+)$/
      );
      if (kubeCredentialMatch) {
        requireEnterpriseAdmin(actor);
        if (request.method !== "DELETE") {
          json(response, 405, {
            error: { code: "method_not_allowed", message: "Method not allowed" },
          });
          return;
        }
        let credentialId = "";
        try {
          credentialId = decodeURIComponent(kubeCredentialMatch[1]);
        } catch {
          // Malformed identifiers use the same non-enumerating response as missing rows.
        }
        const record = await stores.kubeCredentialStore.getById(
          actor.tenantId,
          credentialId
        );
        if (!record) {
          json(response, 404, {
            error: { code: "not_found", message: "Kubernetes credential not found" },
          });
          return;
        }
        await stores.kubeCredentialStore.deleteById({
          tenantId: actor.tenantId,
          credentialId,
        });
        response.writeHead(204);
        response.end();
        return;
      }

      const kubeCredentialActionMatch = url.pathname.match(
        /^\/api\/v1\/kubernetes\/credentials\/([^/]+)\/(validate|disable)$/
      );
      if (request.method === "POST" && kubeCredentialActionMatch) {
        requireEnterpriseAdmin(actor);
        const credentialId = kubeCredentialActionMatch[1];
        const action = kubeCredentialActionMatch[2];
        const record = await stores.kubeCredentialStore.getById(
          actor.tenantId,
          credentialId
        );
        if (!record) {
          json(response, 404, {
            error: { code: "not_found", message: "Kubernetes credential not found" },
          });
          return;
        }
        if (action === "disable") {
          await stores.kubeCredentialStore.updateStatus({
            tenantId: actor.tenantId,
            credentialId,
            status: "disabled",
            updatedBy: actor.userId,
          });
          json(response, 200, { ok: true });
          return;
        }
        await credentialEncryptionStatusService.requireReady({
          tenantId: actor.tenantId,
          enterpriseId: record.enterpriseId,
        });
        const provider = new DBKubeCredentialProvider({
          tenantId: actor.tenantId,
          enterpriseId: record.enterpriseId,
          store: stores.kubeCredentialStore,
          crypto: createKubeSecretCrypto(options.env || process.env),
          requiredProfile: record.credentialProfile,
        });
        const validation = await provider.validateContext(record.contextId);
        await stores.kubeCredentialStore.updateStatus({
          tenantId: actor.tenantId,
          credentialId,
          status: validation.readable ? "active" : "invalid",
          lastValidatedAt: new Date().toISOString(),
          updatedBy: actor.userId,
        });
        json(response, 200, validation);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/v1/copilot/operation-records") {
        const result = await controller.listOperationRecords({
          actor,
          query: Object.fromEntries(url.searchParams.entries()),
        });
        json(response, 200, result);
        return;
      }

      if (url.pathname === "/api/v1/copilot/scheduled-tasks") {
        if (request.method === "GET") {
          const result = await controller.listScheduledTasks({
            actor,
            query: Object.fromEntries(url.searchParams.entries()),
          });
          json(response, 200, result);
          return;
        }
        if (request.method === "POST") {
          const body = await readJsonBody(request);
          const result = await controller.createScheduledTask({ actor, body });
          json(response, 200, result);
          return;
        }
      }

      if (request.method === "GET" && url.pathname === "/api/v1/copilot/scheduled-task-runs") {
        const result = await controller.listScheduledTaskRuns({
          actor,
          query: Object.fromEntries(url.searchParams.entries()),
        });
        json(response, 200, result);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/v1/copilot/approvals") {
        const result = await controller.listApprovals({
          actor,
          query: Object.fromEntries(url.searchParams.entries()),
        });
        json(response, 200, result);
        return;
      }

      const sessionPoliciesMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/sessions\/([^/]+)\/approval-policies$/
      );
      if (request.method === "GET" && sessionPoliciesMatch) {
        const sessionId = decodeURIComponent(sessionPoliciesMatch[1]);
        const session = await stores.sessionStore.getById(
          sessionId,
          actor.tenantId
        );
        if (!session || session.userId !== actor.userId) {
          json(response, 404, {
            error: { code: "not_found", message: "Session not found" },
          });
          return;
        }
        const policies = await stores.approvalPolicyStore.list(actor.tenantId, {
          sessionId,
          userId: actor.userId,
          enterpriseId: actor.enterpriseId,
        });
        json(response, 200, { data: { items: policies.map(toApprovalPolicyJson) } });
        return;
      }

      if (
        request.method === "GET" &&
        url.pathname === "/api/v1/copilot/approval-policies"
      ) {
        requireEnterpriseAdmin(actor);
        const policies = await stores.approvalPolicyStore.list(actor.tenantId, {
          enterpriseId: actor.enterpriseId,
        });
        json(response, 200, { data: { items: policies.map(toApprovalPolicyJson) } });
        return;
      }

      const approvalPolicyMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/approval-policies\/([^/]+)$/
      );
      if (request.method === "DELETE" && approvalPolicyMatch) {
        const policyId = decodeURIComponent(approvalPolicyMatch[1]);
        const policy = await stores.approvalPolicyStore.get(
          actor.tenantId,
          policyId
        );
        const isAdmin = actor.roles.includes("enterprise_admin");
        if (
          !policy ||
          (policy.userId !== actor.userId && !isAdmin) ||
          (actor.enterpriseId && policy.enterpriseId !== actor.enterpriseId)
        ) {
          json(response, 404, {
            error: { code: "not_found", message: "Approval policy not found" },
          });
          return;
        }
        await stores.approvalPolicyStore.revoke(
          actor.tenantId,
          policyId,
          new Date().toISOString()
        );
        response.writeHead(204);
        response.end();
        return;
      }

      const approvalDetailMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/approvals\/([^/]+)$/
      );
      if (request.method === "GET" && approvalDetailMatch) {
        const result = await controller.getApproval({
          actor,
          params: { approvalId: approvalDetailMatch[1] },
        });
        json(response, 200, result);
        return;
      }

      const scheduledTaskRunsMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-tasks\/([^/]+)\/runs$/
      );
      if (request.method === "GET" && scheduledTaskRunsMatch) {
        const result = await controller.listScheduledTaskRuns({
          actor,
          params: { taskId: scheduledTaskRunsMatch[1] },
          query: Object.fromEntries(url.searchParams.entries()),
        });
        json(response, 200, result);
        return;
      }

      const scheduledTaskNotificationReadinessMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-tasks\/([^/]+)\/notification-readiness$/
      );
      if (
        request.method === "GET" &&
        scheduledTaskNotificationReadinessMatch
      ) {
        const result = await controller.getScheduledTaskNotificationReadiness({
          actor,
          params: { taskId: scheduledTaskNotificationReadinessMatch[1] },
        });
        json(response, 200, result);
        return;
      }

      const scheduledTaskActionMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-tasks\/([^/]+)\/(enable|disable|test|recompile-assertions)$/
      );
      if (request.method === "POST" && scheduledTaskActionMatch) {
        const taskId = scheduledTaskActionMatch[1];
        const action = scheduledTaskActionMatch[2];
        if (action === "recompile-assertions") {
          const result = await controller.recompileScheduledTaskAssertions({
            actor,
            params: { taskId },
          });
          json(response, 200, result);
          return;
        }
        if (action === "test") {
          const result = await controller.testScheduledTask({
            actor,
            params: { taskId },
          });
          json(response, 200, result);
          return;
        }
        const result = await controller.setScheduledTaskEnabled({
          actor,
          params: { taskId },
          enabled: action === "enable",
        });
        json(response, 200, result);
        return;
      }

      const scheduledTaskMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-tasks\/([^/]+)$/
      );
      if (scheduledTaskMatch) {
        const taskId = scheduledTaskMatch[1];
        if (request.method === "GET") {
          const result = await controller.getScheduledTask({
            actor,
            params: { taskId },
          });
          json(response, 200, result);
          return;
        }
        if (isScheduledTaskUpdateMethod(request.method)) {
          const body = await readJsonBody(request);
          const result = await controller.updateScheduledTask({
            actor,
            params: { taskId },
            body,
          });
          json(response, 200, result);
          return;
        }
        if (request.method === "DELETE") {
          const result = await controller.deleteScheduledTask({
            actor,
            params: { taskId },
          });
          json(response, 200, result);
          return;
        }
      }

      const scheduledRunEventsMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-task-runs\/([^/]+)\/events$/
      );
      if (request.method === "GET" && scheduledRunEventsMatch) {
        const result = await controller.listScheduledTaskRunEvents({
          actor,
          params: { taskRunId: scheduledRunEventsMatch[1] },
          query: Object.fromEntries(url.searchParams.entries()),
        });
        json(response, 200, result);
        return;
      }

      const scheduledRunEventsStreamMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-task-runs\/([^/]+)\/events\/stream$/
      );
      if (request.method === "GET" && scheduledRunEventsStreamMatch) {
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        response.flushHeaders?.();
        response.write(": connected\n\n");

        let afterSequence = Number(url.searchParams.get("after_sequence") || 0);
        let closed = false;
        const writeEvents = async () => {
          const result = await controller.listScheduledTaskRunEvents({
            actor,
            params: { taskRunId: scheduledRunEventsStreamMatch[1] },
            query: { after_sequence: String(afterSequence) },
          });
          for (const item of result.data || []) {
            afterSequence = Math.max(afterSequence, Number(item.sequence || 0));
            response.write(
              `event: ${item.event_type}\ndata: ${JSON.stringify(item)}\n\n`
            );
          }
          return result.data || [];
        };
        await writeEvents();
        const timer = setInterval(() => {
          void writeEvents().catch(() => {});
        }, 2000);
        const heartbeat = setInterval(() => {
          response.write(": heartbeat\n\n");
        }, 15000);
        const close = () => {
          if (closed) return;
          closed = true;
          clearInterval(timer);
          clearInterval(heartbeat);
          response.end();
        };
        request.on("close", close);
        return;
      }

      const scheduledRunHandoffMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-task-runs\/([^/]+)\/handoff$/
      );
      if (request.method === "POST" && scheduledRunHandoffMatch) {
        const result = await controller.createScheduledTaskRunHandoff({
          actor,
          params: { taskRunId: scheduledRunHandoffMatch[1] },
        });
        json(response, 200, result);
        return;
      }

      const scheduledRunMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/scheduled-task-runs\/([^/]+)$/
      );
      if (request.method === "GET" && scheduledRunMatch) {
        const result = await controller.getScheduledTaskRun({
          actor,
          params: { taskRunId: scheduledRunMatch[1] },
        });
        json(response, 200, result);
        return;
      }

      const operationRecordMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/operation-records\/([^/]+)$/
      );
      if (request.method === "GET" && operationRecordMatch) {
        const result = await controller.getOperationRecord({
          actor,
          params: { operationId: operationRecordMatch[1] },
        });
        json(response, 200, result);
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/v1/copilot/sessions") {
        const result = await controller.listSessions({
          actor,
          query: {
            limit: url.searchParams.get("limit") ?? undefined,
            offset: url.searchParams.get("offset") ?? undefined,
          },
        });
        json(response, 200, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/v1/copilot/sessions") {
        const body = await readJsonBody(request);
        const result = await controller.createSession({ actor, body });
        json(response, 200, result);
        return;
      }

      const sessionMatch = url.pathname.match(/^\/api\/v1\/copilot\/sessions\/([^/]+)$/);
      if (request.method === "GET" && sessionMatch) {
        const result = await controller.getSession({
          actor,
          params: { sessionId: sessionMatch[1] },
        });
        json(response, 200, result);
        return;
      }

      if (request.method === "DELETE" && sessionMatch) {
        try {
          const result = await controller.deleteSession({
            actor,
            params: { sessionId: sessionMatch[1] },
          });
          // P0-3 step 2: 202 (soft-delete acknowledged) or 204 (idempotent
          // no-op when the session was already cleared/absent).
          if (typeof (result as any).status === "number") {
            const typed = result as { status: number; body: unknown };
            if (typed.status === 204 || typed.body == null) {
              response.writeHead(typed.status);
              response.end();
            } else {
              json(response, typed.status, typed.body);
            }
          } else {
            json(response, 200, result);
          }
        } catch (err: any) {
          if (err instanceof NotFoundError) {
            json(response, 404, {
              error: { code: "not_found", message: err.message },
            });
            return;
          }
          throw err;
        }
        return;
      }

      const messageMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/sessions\/([^/]+)\/messages$/
      );
      if (request.method === "POST" && messageMatch) {
        const body = await readJsonBody(request);
        try {
          const result: any = await controller.createMessageRun({
            actor,
            params: { sessionId: messageMatch[1] },
            body,
          });
          // P0-3 step 5: rich 409 path returns { status, body }; happy
          // path remains the legacy `{ data: ... }` shape.
          if (typeof result?.status === "number") {
            json(response, result.status, result.body);
          } else {
            json(response, 200, result);
          }
        } catch (err: any) {
          if (err instanceof NotFoundError) {
            json(response, 404, {
              error: { code: "not_found", message: err.message },
            });
            return;
          }
          throw err;
        }
        return;
      }

      if (request.method === "GET" && messageMatch) {
        try {
          const result = await controller.getSessionMessages({
            actor,
            params: { sessionId: messageMatch[1] },
          });
          json(response, 200, result);
        } catch (err: any) {
          if (err instanceof NotFoundError) {
            json(response, 404, {
              error: { code: "not_found", message: err.message },
            });
            return;
          }
          throw err;
        }
        return;
      }

      // P0-3 step 1: abort an in-flight run.
      const abortRunMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/sessions\/([^/]+)\/runs\/([^/]+)\/abort$/
      );
      if (request.method === "POST" && abortRunMatch) {
        try {
          const result = await controller.abortRun({
            actor,
            params: {
              sessionId: abortRunMatch[1],
              runId: abortRunMatch[2],
            },
          });
          json(response, result.status, result.body);
        } catch (err: any) {
          if (err instanceof NotFoundError) {
            json(response, 404, {
              error: { code: "not_found", message: err.message },
            });
            return;
          }
          throw err;
        }
        return;
      }

      // Force-clear a wedged/active run so the session unlocks immediately
      // instead of waiting for the recovery cron (the 409 panel's
      // "强制清除并重发"). Synchronous — 200 means the run is terminal.
      const forceCancelMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/sessions\/([^/]+)\/runs\/([^/]+)\/force-cancel$/
      );
      if (request.method === "POST" && forceCancelMatch) {
        try {
          const result = await controller.forceCancelRun({
            actor,
            params: {
              sessionId: forceCancelMatch[1],
              runId: forceCancelMatch[2],
            },
          });
          json(response, result.status, result.body);
        } catch (err: any) {
          if (err instanceof NotFoundError) {
            json(response, 404, {
              error: { code: "not_found", message: err.message },
            });
            return;
          }
          throw err;
        }
        return;
      }

      const cancelPendingMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/sessions\/([^/]+)\/cancel-pending$/
      );
      if (request.method === "POST" && cancelPendingMatch) {
        try {
          const result = await controller.cancelPendingApprovals({
            actor,
            params: { sessionId: cancelPendingMatch[1] },
          });
          json(response, 200, result);
        } catch (err: any) {
          if (err instanceof NotFoundError) {
            json(response, 404, {
              error: { code: "not_found", message: err.message },
            });
            return;
          }
          throw err;
        }
        return;
      }

      const eventsMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/sessions\/([^/]+)\/runs\/([^/]+)\/events$/
      );
      if (request.method === "GET" && eventsMatch) {
        response.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        response.flushHeaders?.();
        response.write(": connected\n\n");

        const replay = await controller.streamRunEvents({
          actor,
          params: {
            sessionId: eventsMatch[1],
            runId: eventsMatch[2],
          },
          query: {
            after_sequence: url.searchParams.get("after_sequence") || "0",
          },
        });

        for (const event of replay.events) {
          response.write(formatSseEvent(event));
        }

        if (replay.events.some(isTerminalCopilotEvent)) {
          response.end();
          return;
        }

        let closed = false;
        let unsubscribe = () => {};
        const heartbeat = setInterval(() => {
          response.write(": heartbeat\n\n");
        }, 15000);
        const closeStream = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          response.end();
        };

        unsubscribe = broker.subscribe(eventsMatch[2], actor.tenantId, (event) => {
          if (closed) return;
          response.write(formatSseEvent(event.payload));
          // Without this, after the LLM finishes and publishes
          // run.status:done, the SSE connection stays open indefinitely.
          // The browser's EventSource keeps the request alive, the
          // frontend's sendMessage saga stays in its for-await loop
          // because no terminator arrives, and `sending: true` never
          // flips — the UI shows "正在思考..." forever even though
          // the run is completed server-side. Closing the stream here
          // forces the saga's loop to exit; the frontend reducer fix
          // (sending: false on run.status terminal) is the secondary
          // belt-and-suspenders guarantee.
          if (isTerminalCopilotEvent(event.payload)) {
            closeStream();
          }
        });

        request.on("close", closeStream);
        return;
      }

      const approvalMatch = url.pathname.match(
        /^\/api\/v1\/copilot\/approvals\/([^/]+)\/decisions$/
      );
      if (request.method === "POST" && approvalMatch) {
        const body = await readJsonBody(request);
        const result = await controller.decideApproval({
          actor,
          params: { approvalId: approvalMatch[1] },
          body,
        });
        json(response, 200, result);
        return;
      }

      json(response, 404, {
        error: { code: "not_found", message: "Route not found" },
      });
    } catch (error: any) {
      if (error?.statusCode) {
        json(response, error.statusCode, {
          error: {
            code: error.code || "request_error",
            message: error.message,
          },
        });
        return;
      }
      if (url.pathname.startsWith("/api/v1/integrations/feishu/")) {
        console.error("[http] Feishu integration request failed", {
          method: request.method,
          path: url.pathname,
          errorType:
            error && typeof error === "object" && error.constructor
              ? error.constructor.name
              : "UnknownError",
        });
        json(response, 500, {
          error: {
            code: "internal_error",
            message: "Feishu integration request failed",
          },
        });
        return;
      }
      // Surface unhandled errors so 500s leave a paper trail. Without this
      // the controller's rethrows vanish and any abort/run debugging from
      // production logs is impossible.
      console.error("[http] unhandled error", {
        method: request.method,
        path: url.pathname,
        message: error?.message,
        stack: error?.stack,
      });
      json(response, 500, {
        error: {
          code: "internal_error",
          message: error.message,
        },
      });
    }
  });

  if ((options.env || process.env).COPILOT_DISABLE_APPROVAL_RESUME_WORKER !== "1") {
    let recoveryRunning = false;
    const recoverApprovedRuns = async () => {
      if (recoveryRunning) return;
      recoveryRunning = true;
      try {
        await controller.recoverApprovedRuns();
      } catch (error) {
        console.warn("[approval-resume] recovery failed", {
          error: error instanceof Error ? error.message : "unknown_error",
        });
      } finally {
        recoveryRunning = false;
      }
    };
    server.once("listening", () => {
      void recoverApprovedRuns();
    });
    const approvalResumeTimer = setInterval(() => {
      void recoverApprovedRuns();
    }, 5_000);
    approvalResumeTimer.unref?.();
    stores.cleanup.push(() => clearInterval(approvalResumeTimer));
  }

  server.on("close", () => {
    for (const cleanup of stores.cleanup) {
      void cleanup();
    }
  });

  if (options.enableFeishuClientLifecycle) {
    let refreshingFeishuConfig = false;
    const refreshFeishuRuntimeConfig = async () => {
      if (refreshingFeishuConfig) return;
      refreshingFeishuConfig = true;
      try {
        const latest = await stores.feishuRuntimeConfigStore.getLatest();
        if (!latest) {
          if (activeFeishuEnterpriseId) {
            activeFeishuEnterpriseId = undefined;
            activeFeishuConfigRevision = 0;
            await applyFeishuRuntimeConfig({
              ...config.feishu,
              enabled: false,
              appId: "",
              appSecret: "",
            });
          } else if (!hasAppliedFeishuRuntime) {
            await applyFeishuRuntimeConfig({ ...config.feishu });
          }
          return;
        }
        if (
          latest.enterpriseId === activeFeishuEnterpriseId &&
          latest.configRevision === activeFeishuConfigRevision
        ) {
          return;
        }
        const persisted = await feishuRuntimeConfigService.getRuntimeConfig(
          latest.enterpriseId
        );
        if (!persisted) return;
        await applyFeishuRuntimeConfig(persisted);
        activeFeishuEnterpriseId = latest.enterpriseId;
        activeFeishuConfigRevision = latest.configRevision;
      } finally {
        refreshingFeishuConfig = false;
      }
    };
    server.once("listening", () => {
      void refreshFeishuRuntimeConfig().catch(() => {
        console.warn("[feishu] runtime configuration failed to start");
      });
    });
    const configuredRefreshInterval = Number(
      (options.env || process.env).FEISHU_CONFIG_REFRESH_INTERVAL_MS
    );
    const refreshIntervalMs =
      Number.isFinite(configuredRefreshInterval) &&
      configuredRefreshInterval >= 5000
        ? configuredRefreshInterval
        : 10000;
    const refreshTimer = setInterval(() => {
      void refreshFeishuRuntimeConfig().catch(() => {
        console.warn("[feishu] runtime configuration refresh failed");
      });
    }, refreshIntervalMs);
    stores.cleanup.push(() => clearInterval(refreshTimer));
    server.once("close", () => {
      feishuInboxWorker?.stop();
      feishuOutboxWorker?.stop();
      feishuCardRecoveryWorker?.stop();
      feishuClientRuntime?.close();
    });
  }

  return server;
}
