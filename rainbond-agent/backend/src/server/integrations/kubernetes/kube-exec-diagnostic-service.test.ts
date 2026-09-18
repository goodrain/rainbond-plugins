import { describe, expect, it, vi } from "vitest";
import { KubeExecDiagnosticService } from "./kube-exec-diagnostic-service.js";

function createService() {
  const execDiagnosticCommand = vi.fn(async () => ({
    stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 100 90 10 90% /",
    stderr: "",
    exitCode: 0,
    truncated: false,
  }));
  const request = vi.fn(async () => ({
    metadata: { name: "web-0", namespace: "default", uid: "pod-1" },
    status: { phase: "Running" },
    spec: { containers: [{ name: "web" }] },
  }));
  const service = new KubeExecDiagnosticService({
    credentialProvider: {
      getClient: vi.fn(async () => ({ contextId: "prod", request, execDiagnosticCommand })),
    },
  });
  return { service, request, execDiagnosticCommand };
}

describe("KubeExecDiagnosticService", () => {
  it("maps a fixed filesystem diagnostic without accepting a command", async () => {
    const { service, execDiagnosticCommand } = createService();
    const result = await service.execute({
      context_id: "prod",
      namespace: "default",
      pod: "web-0",
      container: "web",
      operation: "filesystem_usage",
      diagnostic_run_id: "run-1",
    });
    expect(execDiagnosticCommand).toHaveBeenCalledWith({
      namespace: "default",
      pod: "web-0",
      container: "web",
      command: ["df", "-P"],
      timeoutMs: 30000,
      maxBytes: 131072,
    });
    expect(result).toMatchObject({ operation: "filesystem_usage", pod_uid: "pod-1", exit_code: 0 });
  });

  it.each([
    { operation: "shell", arguments: {} },
    { operation: "dns_lookup", arguments: { host: "--help" } },
    { operation: "tcp_connect", arguments: { host: "db;cat /token", port: 3306 } },
    { operation: "http_get", arguments: { url: "file:///var/run/secrets/token" } },
  ])("rejects unsupported or injectable input: %j", async ({ operation, arguments: args }) => {
    const { service, execDiagnosticCommand } = createService();
    await expect(service.execute({
      context_id: "prod", namespace: "default", pod: "web-0", container: "web",
      operation, arguments: args, diagnostic_run_id: "run-1",
    })).rejects.toThrow();
    expect(execDiagnosticCommand).not.toHaveBeenCalled();
  });

  it("rejects raw command, stdin, and tty fields even for a valid operation", async () => {
    const { service, execDiagnosticCommand } = createService();
    await expect(service.execute({
      context_id: "prod", namespace: "default", pod: "web-0", container: "web",
      operation: "process_snapshot", diagnostic_run_id: "run-1",
      command: ["cat", "/var/run/secrets/token"], stdin: "x", tty: true,
    })).rejects.toThrow("forbidden");
    expect(execDiagnosticCommand).not.toHaveBeenCalled();
  });
});
