import { sanitizeKubeObject } from "./kube-sanitize.js";
import type { KubeOperationCredentialProvider } from "./kube-operation-service.js";

interface ExecDiagnosticInput {
  context_id?: string;
  contextId?: string;
  region_name?: string;
  regionName?: string;
  namespace?: string;
  pod?: string;
  container?: string;
  operation?: string;
  arguments?: Record<string, unknown>;
  diagnostic_run_id?: string;
  diagnosticRunId?: string;
  command?: unknown;
  shell?: unknown;
  stdin?: unknown;
  tty?: unknown;
}

const OPERATIONS = new Set([
  "process_snapshot",
  "listening_ports",
  "filesystem_usage",
  "dns_lookup",
  "tcp_connect",
  "http_get",
  "route_summary",
]);

export class KubeExecDiagnosticService {
  constructor(private readonly options: {
    credentialProvider: KubeOperationCredentialProvider;
  }) {}

  async execute(input: ExecDiagnosticInput): Promise<Record<string, unknown>> {
    if (
      input.command !== undefined ||
      input.shell !== undefined ||
      input.stdin !== undefined ||
      input.tty !== undefined
    ) {
      throw new Error("raw command, shell, stdin, and tty fields are forbidden");
    }
    const contextId = requireString(
      input.context_id || input.contextId || input.region_name || input.regionName,
      "context_id or region_name"
    );
    const namespace = requireSegment(input.namespace, "namespace");
    const pod = requireSegment(input.pod, "pod");
    const container = requireSegment(input.container, "container");
    const operation = requireString(input.operation, "operation");
    if (!OPERATIONS.has(operation)) throw new Error("unsupported diagnostic operation");
    const diagnosticRunId = requireSegment(
      input.diagnostic_run_id || input.diagnosticRunId,
      "diagnostic_run_id"
    );
    const args = asRecord(input.arguments);
    const command = buildCommand(operation, args);
    const client = await this.options.credentialProvider.getClient(contextId);
    if (!client.execDiagnosticCommand) {
      throw new Error("Kubernetes exec streaming capability is unavailable");
    }
    const podObject = asRecord(await client.request(
      "GET",
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}`
    ));
    if (podObject.status?.phase !== "Running") {
      throw new Error("diagnostic exec requires a Running Pod");
    }
    if (!array(podObject.spec?.containers).some((item) => item?.name === container)) {
      throw new Error("diagnostic container does not exist in the Pod");
    }
    const result = await client.execDiagnosticCommand({
      namespace,
      pod,
      container,
      command,
      timeoutMs: 30000,
      maxBytes: 131072,
    });
    return {
      context_id: client.contextId,
      namespace,
      pod,
      pod_uid: String(podObject.metadata?.uid || ""),
      container,
      operation,
      diagnostic_run_id: diagnosticRunId,
      exit_code: result.exitCode,
      stdout: sanitizeKubeObject(result.stdout),
      stderr: sanitizeKubeObject(result.stderr),
      truncated: result.truncated,
      read_only: true,
    };
  }
}

function buildCommand(operation: string, args: Record<string, any>): string[] {
  if (operation === "process_snapshot") {
    assertOnlyKeys(args, []);
    return ["ps", "-o", "pid,ppid,stat,comm"];
  }
  if (operation === "listening_ports") {
    assertOnlyKeys(args, []);
    return ["ss", "-lntu"];
  }
  if (operation === "filesystem_usage") {
    assertOnlyKeys(args, []);
    return ["df", "-P"];
  }
  if (operation === "route_summary") {
    assertOnlyKeys(args, []);
    return ["ip", "route", "show"];
  }
  if (operation === "dns_lookup") {
    assertOnlyKeys(args, ["host"]);
    return ["nslookup", requireHost(args.host)];
  }
  if (operation === "tcp_connect") {
    assertOnlyKeys(args, ["host", "port", "timeout_seconds"]);
    const timeout = boundedTimeout(args.timeout_seconds);
    return ["nc", "-z", "-v", "-w", String(timeout), requireHost(args.host), String(requirePort(args.port))];
  }
  assertOnlyKeys(args, ["url", "timeout_seconds"]);
  const timeout = boundedTimeout(args.timeout_seconds);
  return ["wget", "--spider", "-S", `--timeout=${timeout}`, requireHttpUrl(args.url)];
}

function assertOnlyKeys(value: Record<string, unknown>, allowed: string[]): void {
  const allowedSet = new Set(allowed);
  if (Object.keys(value).some((key) => !allowedSet.has(key))) {
    throw new Error("diagnostic arguments contain unsupported fields");
  }
}

function requireHost(value: unknown): string {
  const host = requireString(value, "host");
  if (
    host.startsWith("-") ||
    host.length > 253 ||
    !/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\]|[0-9A-Fa-f:]+)$/.test(host)
  ) {
    throw new Error("host is invalid");
  }
  return host;
}

function requirePort(value: unknown): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port is invalid");
  return port;
}

function boundedTimeout(value: unknown): number {
  const timeout = value === undefined ? 5 : Number(value);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 15) {
    throw new Error("timeout_seconds is invalid");
  }
  return timeout;
}

function requireHttpUrl(value: unknown): string {
  const raw = requireString(value, "url");
  if (raw.length > 2048) throw new Error("url is invalid");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("url is invalid");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new Error("url is invalid");
  }
  if (
    parsed.hostname === "169.254.169.254" ||
    parsed.hostname.toLowerCase() === "metadata.google.internal"
  ) {
    throw new Error("url targets a denied metadata endpoint");
  }
  return parsed.toString();
}

function requireString(value: unknown, field: string): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  throw new Error(`${field} is required`);
}

function requireSegment(value: unknown, field: string): string {
  const segment = requireString(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) throw new Error(`${field} is invalid`);
  return segment;
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, any>
    : {};
}

function array(value: unknown): any[] {
  return Array.isArray(value) ? value : [];
}
