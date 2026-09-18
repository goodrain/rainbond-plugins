import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";
import { DEFAULT_CONSOLE_BASE_URL } from "./server-config.js";

function readProxyEnv(env: NodeJS.ProcessEnv, name: string): string {
  return env[name]?.trim() || env[name.toUpperCase()]?.trim() || "";
}

function parseHttpUrl(value: string, name: string): URL {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return url;
  } catch {
    // URL errors can contain proxy credentials; never propagate the original error.
  }
  throw new Error(
    `Invalid ${name}: expected an http:// or https:// URL`
  );
}

function getProxyBypassList(env: NodeJS.ProcessEnv): string {
  const consoleBaseUrl = env.COPILOT_CONSOLE_BASE_URL || DEFAULT_CONSOLE_BASE_URL;
  // Console provides login identity, MCP and internal credentials. It must
  // remain reachable directly even when an outbound proxy cannot resolve
  // Kubernetes short service names such as rbd-app-ui.rbd-system.
  const url = parseHttpUrl(consoleBaseUrl, "COPILOT_CONSOLE_BASE_URL");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return [readProxyEnv(env, "no_proxy"), `${url.hostname}:${port}`]
    .filter(Boolean)
    .join(",");
}

/** Configure once at startup, after .env loading and before any outbound fetch. */
export function configureHttpProxy(env: NodeJS.ProcessEnv = process.env): void {
  const httpProxy = readProxyEnv(env, "http_proxy");
  const httpsProxy = readProxyEnv(env, "https_proxy");
  if (!httpProxy && !httpsProxy) return;

  if (httpProxy) parseHttpUrl(httpProxy, "http_proxy/HTTP_PROXY");
  if (httpsProxy) parseHttpUrl(httpsProxy, "https_proxy/HTTPS_PROXY");

  // Node 20 fetch (including the LLM SDK) shares Undici's global dispatcher.
  // Explicit empty values prevent implicit reads from a different environment.
  setGlobalDispatcher(new EnvHttpProxyAgent({
    httpProxy,
    httpsProxy,
    noProxy: getProxyBypassList(env),
  }));
}
