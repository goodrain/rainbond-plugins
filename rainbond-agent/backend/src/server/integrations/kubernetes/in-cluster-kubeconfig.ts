import { readFile } from "node:fs/promises";

const TOKEN_PATH = "/var/run/secrets/kubernetes.io/serviceaccount/token";
const CA_PATH = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt";
const NAMESPACE_PATH = "/var/run/secrets/kubernetes.io/serviceaccount/namespace";

export interface BuildInClusterKubeconfigOptions {
  contextName?: string;
  clusterName?: string;
  namespace?: string;
  env?: Record<string, string | undefined>;
}

export async function buildInClusterKubeconfig(
  options: BuildInClusterKubeconfigOptions = {}
): Promise<string> {
  const env = options.env || process.env;
  const host = env.KUBERNETES_SERVICE_HOST;
  const port = env.KUBERNETES_SERVICE_PORT || "443";
  if (!host) {
    throw new Error("KUBERNETES_SERVICE_HOST is not configured");
  }
  const token = (await readFile(TOKEN_PATH, "utf8")).trim();
  const ca = await readFile(CA_PATH);
  const namespace =
    options.namespace ||
    (await readFile(NAMESPACE_PATH, "utf8").then((value) => value.trim()).catch(() => "default"));
  const contextName = options.contextName || "in-cluster";
  const clusterName = options.clusterName || contextName;
  const userName = `${contextName}-user`;
  const server = `https://${host}:${port}`;
  const caData = ca.toString("base64");

  return [
    "apiVersion: v1",
    "kind: Config",
    "clusters:",
    `- name: ${quote(clusterName)}`,
    "  cluster:",
    `    server: ${quote(server)}`,
    `    certificate-authority-data: ${quote(caData)}`,
    "users:",
    `- name: ${quote(userName)}`,
    "  user:",
    `    token: ${quote(token)}`,
    "contexts:",
    `- name: ${quote(contextName)}`,
    "  context:",
    `    cluster: ${quote(clusterName)}`,
    `    user: ${quote(userName)}`,
    `    namespace: ${quote(namespace)}`,
    `current-context: ${quote(contextName)}`,
    "",
  ].join("\n");
}

function quote(value: string): string {
  return JSON.stringify(value);
}
