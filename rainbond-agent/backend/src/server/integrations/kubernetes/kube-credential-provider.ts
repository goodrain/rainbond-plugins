import * as http from "node:http";
import * as https from "node:https";
import { Writable } from "node:stream";
import { readFile } from "node:fs/promises";
import { URL } from "node:url";
import { Exec, KubeConfig } from "@kubernetes/client-node";
import YAML from "yaml";
import { sanitizeKubeError } from "./kube-sanitize.js";
import type {
  KubeExecCommandInput,
  KubeExecCommandResult,
  KubeRestClient,
} from "./kube-operation-service.js";

export interface KubeContextSummary {
  contextId: string;
  name: string;
  clusterName: string;
  namespace?: string;
  current: boolean;
}

export interface KubeContextValidation {
  contextId: string;
  readable: boolean;
  writable: boolean;
  serverVersion?: string;
  capabilities?: Record<string, KubeCapabilityResult>;
  gaps?: string[];
  error?: string;
}

export interface KubeCapabilityResult {
  allowed: boolean;
  reason: "ssar_allowed" | "ssar_denied" | "api_unavailable";
  apiGroup?: string;
  resource?: string;
  verb?: string;
}

export interface KubeCredentialProvider {
  listContexts(): Promise<KubeContextSummary[]>;
  validateContext(contextId: string): Promise<KubeContextValidation>;
  getClient(contextId: string): Promise<KubeRestClient>;
}

interface KubeConfigCluster {
  name: string;
  cluster?: {
    server?: string;
    "certificate-authority-data"?: string;
    "insecure-skip-tls-verify"?: boolean;
  };
}

interface KubeConfigUser {
  name: string;
  user?: {
    token?: string;
    username?: string;
    password?: string;
    "client-certificate-data"?: string;
    "client-key-data"?: string;
  };
}

interface KubeConfigContext {
  name: string;
  context?: {
    cluster?: string;
    user?: string;
    namespace?: string;
  };
}

interface ParsedKubeConfig {
  clusters?: KubeConfigCluster[];
  users?: KubeConfigUser[];
  contexts?: KubeConfigContext[];
  "current-context"?: string;
}

export interface FileKubeCredentialProviderOptions {
  kubeconfigPath?: string;
  contextPrefix?: string;
}

export class FileKubeCredentialProvider implements KubeCredentialProvider {
  private parsed: ParsedKubeConfig | null = null;

  constructor(private readonly options: FileKubeCredentialProviderOptions = {}) {}

  async listContexts(): Promise<KubeContextSummary[]> {
    const config = await this.load();
    const current = config["current-context"] || "";
    return (config.contexts || [])
      .filter((item) => this.isAllowedContext(item.name))
      .map((item) => ({
        contextId: item.name,
        name: item.name,
        clusterName: item.context?.cluster || "",
        namespace: item.context?.namespace,
        current: item.name === current,
      }));
  }

  async validateContext(contextId: string): Promise<KubeContextValidation> {
    try {
      const client = await this.getClient(contextId);
      return await validateKubeClientAccess(client);
    } catch (error) {
      return {
        contextId,
        readable: false,
        writable: false,
        error: sanitizeKubeError(error),
      };
    }
  }

  async getClient(contextId: string): Promise<KubeRestClient> {
    if (!this.isAllowedContext(contextId)) {
      throw new Error(`Kubernetes context is not allowed: ${contextId}`);
    }
    const config = await this.load();
    const context = (config.contexts || []).find((item) => item.name === contextId);
    if (!context?.context?.cluster) {
      throw new Error(`Kubernetes context not found: ${contextId}`);
    }
    const cluster = (config.clusters || []).find(
      (item) => item.name === context.context?.cluster
    );
    const user = (config.users || []).find(
      (item) => item.name === context.context?.user
    );
    if (!cluster?.cluster?.server) {
      throw new Error(`Kubernetes cluster server not found for context: ${contextId}`);
    }

    return new NodeKubeRestClient({
      contextId,
      server: cluster.cluster.server,
      defaultNamespace: context.context.namespace,
      token: user?.user?.token,
      username: user?.user?.username,
      password: user?.user?.password,
      caData: cluster.cluster["certificate-authority-data"],
      certData: user?.user?.["client-certificate-data"],
      keyData: user?.user?.["client-key-data"],
      insecureSkipTlsVerify: cluster.cluster["insecure-skip-tls-verify"] === true,
    });
  }

  private async load(): Promise<ParsedKubeConfig> {
    if (this.parsed) return this.parsed;
    const kubeconfigPath =
      this.options.kubeconfigPath || process.env.RAINBOND_AGENT_KUBECONFIG;
    if (!kubeconfigPath) {
      throw new Error("RAINBOND_AGENT_KUBECONFIG is not configured");
    }
    const content = await readFile(kubeconfigPath, "utf8");
    const parsed = (YAML.parse(content) || {}) as ParsedKubeConfig;
    this.parsed = parsed;
    return parsed;
  }

  private isAllowedContext(contextId: string): boolean {
    const prefix =
      this.options.contextPrefix ?? process.env.RAINBOND_AGENT_KUBE_CONTEXT_PREFIX;
    return !prefix || contextId.startsWith(prefix);
  }
}

export interface NodeKubeRestClientOptions {
  contextId: string;
  server: string;
  defaultNamespace?: string;
  token?: string;
  username?: string;
  password?: string;
  caData?: string;
  certData?: string;
  keyData?: string;
  insecureSkipTlsVerify?: boolean;
}

export class NodeKubeRestClient implements KubeRestClient {
  readonly contextId: string;
  readonly defaultNamespace?: string;

  constructor(private readonly options: NodeKubeRestClientOptions) {
    this.contextId = options.contextId;
    this.defaultNamespace = options.defaultNamespace;
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    contentType = "application/json"
  ): Promise<unknown> {
    const url = new URL(path, ensureTrailingSlash(this.options.server));
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (payload !== undefined) {
      headers["content-type"] = contentType;
      headers["content-length"] = String(Buffer.byteLength(payload));
    }
    if (this.options.token) {
      headers.authorization = `Bearer ${this.options.token}`;
    } else if (this.options.username || this.options.password) {
      headers.authorization = `Basic ${Buffer.from(
        `${this.options.username || ""}:${this.options.password || ""}`
      ).toString("base64")}`;
    }

    const client = url.protocol === "http:" ? http : https;
    return await new Promise((resolve, reject) => {
      const request = client.request(
        url,
        {
          method,
          headers,
          ca: decodeBase64(this.options.caData),
          cert: decodeBase64(this.options.certData),
          key: decodeBase64(this.options.keyData),
          rejectUnauthorized: this.options.insecureSkipTlsVerify ? false : undefined,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let responseBytes = 0;
          response.on("data", (chunk) => {
            const buffer = Buffer.from(chunk);
            responseBytes += buffer.byteLength;
            if (responseBytes > 2 * 1024 * 1024) {
              response.destroy(new Error("Kubernetes API response exceeds 2 MiB limit"));
              return;
            }
            chunks.push(buffer);
          });
          response.on("error", reject);
          response.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            const parsed = parseJsonOrText(text);
            const statusCode = response.statusCode || 0;
            if (statusCode < 200 || statusCode >= 300) {
              reject(
                new Error(
                  `Kubernetes API ${method} ${path} failed with ${statusCode}: ${sanitizeKubeError(
                    typeof parsed === "string" ? parsed : JSON.stringify(parsed)
                  )}`
                )
              );
              return;
            }
            resolve(parsed);
          });
        }
      );
      request.on("error", reject);
      request.setTimeout(30_000, () => {
        request.destroy(new Error("Kubernetes API request timed out"));
      });
      if (payload !== undefined) {
        request.write(payload);
      }
      request.end();
    });
  }

  async execDiagnosticCommand(
    input: KubeExecCommandInput
  ): Promise<KubeExecCommandResult> {
    const kubeConfig = new KubeConfig();
    const clusterName = `cluster:${this.contextId}`;
    const userName = `user:${this.contextId}`;
    kubeConfig.loadFromOptions({
      clusters: [{
        name: clusterName,
        server: this.options.server,
        caData: this.options.caData,
        skipTLSVerify: this.options.insecureSkipTlsVerify === true,
      }],
      users: [{
        name: userName,
        token: this.options.token,
        username: this.options.username,
        password: this.options.password,
        certData: this.options.certData,
        keyData: this.options.keyData,
      }],
      contexts: [{
        name: this.contextId,
        cluster: clusterName,
        user: userName,
        namespace: input.namespace,
      }],
      currentContext: this.contextId,
    });
    const output = new BoundedExecOutput(input.maxBytes);
    const exec = new Exec(kubeConfig);
    let status: any;
    return await new Promise<KubeExecCommandResult>(async (resolve, reject) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        if (timeout) clearTimeout(timeout);
        if (error) {
          reject(error);
          return;
        }
        resolve({
          stdout: output.stdout,
          stderr: output.stderr,
          exitCode: readExecExitCode(status),
          truncated: output.truncated,
        });
      };
      try {
        const socket = await exec.exec(
          input.namespace,
          input.pod,
          input.container,
          input.command,
          output.stdoutWriter,
          output.stderrWriter,
          null,
          false,
          (nextStatus) => {
            status = nextStatus;
            finish();
          }
        );
        if (settled) {
          socket.close();
          return;
        }
        socket.once("close", () => finish());
        socket.once("error", (error: Error) => finish(error));
        timeout = setTimeout(() => {
          try {
            if (typeof (socket as any).terminate === "function") (socket as any).terminate();
            else socket.close();
          } finally {
            finish(new Error("Kubernetes exec diagnostic timed out"));
          }
        }, input.timeoutMs);
      } catch (error) {
        finish(error);
      }
    });
  }
}

class BoundedExecOutput {
  private stdoutChunks: Buffer[] = [];
  private stderrChunks: Buffer[] = [];
  private usedBytes = 0;
  truncated = false;

  readonly stdoutWriter = new Writable({
    write: (chunk, _encoding, callback) => {
      this.append("stdout", chunk);
      callback();
    },
  });

  readonly stderrWriter = new Writable({
    write: (chunk, _encoding, callback) => {
      this.append("stderr", chunk);
      callback();
    },
  });

  constructor(private readonly maxBytes: number) {}

  get stdout(): string {
    return Buffer.concat(this.stdoutChunks).toString("utf8");
  }

  get stderr(): string {
    return Buffer.concat(this.stderrChunks).toString("utf8");
  }

  private append(target: "stdout" | "stderr", chunk: unknown): void {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    const remaining = Math.max(0, this.maxBytes - this.usedBytes);
    if (remaining === 0) {
      this.truncated = true;
      return;
    }
    const accepted = buffer.subarray(0, remaining);
    this.usedBytes += accepted.byteLength;
    if (accepted.byteLength < buffer.byteLength) this.truncated = true;
    if (target === "stdout") this.stdoutChunks.push(accepted);
    else this.stderrChunks.push(accepted);
  }
}

function readExecExitCode(status: any): number | null {
  const causes = Array.isArray(status?.details?.causes) ? status.details.causes : [];
  const exitCode = causes.find((cause: any) => cause?.reason === "ExitCode")?.message;
  if (exitCode !== undefined && Number.isInteger(Number(exitCode))) return Number(exitCode);
  return status?.status === "Success" ? 0 : null;
}

export async function validateKubeClientAccess(
  client: KubeRestClient
): Promise<KubeContextValidation> {
  const version = await client.request("GET", "/version");
  const serverVersion = readServerVersion(version);
  let discoveryAllowed = true;
  try {
    await client.request("GET", "/api");
    await client.request("GET", "/apis");
  } catch {
    discoveryAllowed = false;
  }

  const checks = [
    ["pods_read", "", "pods", "list"],
    ["pods_logs", "", "pods/log", "get"],
    ["pods_exec", "", "pods/exec", "create"],
    ["pods_delete", "", "pods", "delete"],
    ["pods_eviction", "policy", "pods/eviction", "create"],
    ["workloads_patch", "apps", "deployments", "patch"],
    ["nodes_read", "", "nodes", "list"],
    ["events_read", "", "events", "list"],
    ["metrics_read", "metrics.k8s.io", "pods", "list"],
    ["storage_read", "", "persistentvolumeclaims", "list"],
    ["pvc_expand", "", "persistentvolumeclaims", "patch"],
    ["jobs_manage", "batch", "jobs", "create"],
  ] as const;
  const capabilities: Record<string, KubeCapabilityResult> = {
    api_discovery: {
      allowed: discoveryAllowed,
      reason: discoveryAllowed ? "ssar_allowed" : "api_unavailable",
    },
  };
  for (const [key, group, resource, verb] of checks) {
    capabilities[key] = await reviewCapability(client, group, resource, verb);
  }
  const legacyCreatePods = await reviewCapability(client, "", "pods", "create");
  const gaps = Object.values(capabilities)
    .filter((item) => !item.allowed && item.resource && item.verb)
    .map((item) => `${item.resource}:${item.verb}`);
  return {
    contextId: client.contextId,
    readable: true,
    writable: legacyCreatePods.allowed,
    ...(serverVersion ? { serverVersion } : {}),
    capabilities,
    gaps,
  };
}

async function reviewCapability(
  client: KubeRestClient,
  group: string,
  resource: string,
  verb: string
): Promise<KubeCapabilityResult> {
  try {
    const review = await client.request(
      "POST",
      "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
      {
        apiVersion: "authorization.k8s.io/v1",
        kind: "SelfSubjectAccessReview",
        spec: { resourceAttributes: { group, resource, verb } },
      }
    );
    const allowed = Boolean(
      review &&
        typeof review === "object" &&
        (review as { status?: { allowed?: boolean } }).status?.allowed
    );
    return {
      allowed,
      reason: allowed ? "ssar_allowed" : "ssar_denied",
      apiGroup: group,
      resource,
      verb,
    };
  } catch {
    return {
      allowed: false,
      reason: "api_unavailable",
      apiGroup: group,
      resource,
      verb,
    };
  }
}

function readServerVersion(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const version = (value as { gitVersion?: unknown }).gitVersion;
  return typeof version === "string" && version ? version : undefined;
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function decodeBase64(value?: string): Buffer | undefined {
  return value ? Buffer.from(value, "base64") : undefined;
}

function parseJsonOrText(value: string): unknown {
  if (!value) return {};
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
