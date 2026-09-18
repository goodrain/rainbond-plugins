// @vitest-environment node
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureHttpProxy } from "../../../src/server/config/http-proxy.js";
import { loadServerEnv } from "../../../src/server/config/load-server-env.js";
import { AuthSubjectResolver } from "../../../src/server/auth/auth-subject-resolver.js";
import { RainbondMcpClient } from "../../../src/server/integrations/rainbond-mcp/client.js";

const originalDispatcher = getGlobalDispatcher();
const servers: Server[] = [];
const sockets = new Set<Socket>();
const proxyEnvNames = [
  "http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
  "COPILOT_CONSOLE_BASE_URL",
];

async function listen(server: Server): Promise<string> {
  servers.push(server);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function startProxy(origin: string) {
  const targets: string[] = [];
  const server = createServer();
  server.on("connect", (request, client, head) => {
    targets.push(request.url!);
    // HTTPS tests assert CONNECT routing without contacting an external TLS host.
    if (request.url!.endsWith(":443")) {
      client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const upstream = connect(Number(new URL(origin).port), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
  });
  return { url: await listen(server), targets };
}

beforeEach(() => {
  for (const name of proxyEnvNames) vi.stubEnv(name, "");
});

afterEach(async () => {
  const dispatcher = getGlobalDispatcher();
  setGlobalDispatcher(originalDispatcher);
  if (dispatcher !== originalDispatcher) await dispatcher.destroy();
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.splice(0).map((server) =>
    new Promise<void>((resolve) => server.close(() => resolve()))
  ));
  vi.unstubAllEnvs();
});

describe("configureHttpProxy", () => {
  it("preserves the existing dispatcher and direct requests without a proxy", async () => {
    const origin = await listen(createServer((_req, res) => res.end("direct")));
    configureHttpProxy();
    expect(getGlobalDispatcher()).toBe(originalDispatcher);
    expect(await (await fetch(origin)).text()).toBe("direct");
  });

  it.each([
    ["http_proxy", "https_proxy"],
    ["HTTP_PROXY", "HTTPS_PROXY"],
  ])("routes HTTP through %s and HTTPS through %s", async (httpName, httpsName) => {
    const origin = await listen(createServer((_req, res) => res.end("proxied")));
    const httpProxy = await startProxy(origin);
    const httpsProxy = await startProxy(origin);
    vi.stubEnv(httpName, httpProxy.url);
    vi.stubEnv(httpsName, httpsProxy.url);
    configureHttpProxy();

    expect(await (await fetch("http://proxy-target.invalid/test")).text()).toBe("proxied");
    await expect(fetch("https://proxy-target.invalid/test")).rejects.toThrow();
    expect(httpProxy.targets).toEqual(["proxy-target.invalid:80"]);
    expect(httpsProxy.targets).toEqual(["proxy-target.invalid:443"]);
  });

  it("prefers lowercase proxy values when both cases are configured", async () => {
    const origin = await listen(createServer((_req, res) => res.end("lowercase")));
    const preferred = await startProxy(origin);
    const ignored = await startProxy(origin);
    for (const name of ["http_proxy", "https_proxy"]) vi.stubEnv(name, preferred.url);
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY"]) vi.stubEnv(name, ignored.url);
    configureHttpProxy();

    expect(await (await fetch("http://proxy-target.invalid")).text()).toBe("lowercase");
    await expect(fetch("https://proxy-target.invalid")).rejects.toThrow();
    expect(preferred.targets).toEqual(["proxy-target.invalid:80", "proxy-target.invalid:443"]);
    expect(ignored.targets).toEqual([]);
  });

  it("uses http_proxy for HTTPS when https_proxy is absent", async () => {
    const proxy = await startProxy("http://127.0.0.1");
    vi.stubEnv("http_proxy", proxy.url);
    configureHttpProxy();
    await expect(fetch("https://proxy-target.invalid")).rejects.toThrow();
    expect(proxy.targets).toEqual(["proxy-target.invalid:443"]);
  });

  it("uses proxy settings loaded from .env before making requests", async () => {
    const origin = await listen(createServer((_req, res) => res.end("from-env")));
    const proxy = await startProxy(origin);
    const cwd = await mkdtemp(join(tmpdir(), "copilot-proxy-env-"));
    try {
      delete process.env.http_proxy;
      await writeFile(join(cwd, ".env"), `http_proxy=${proxy.url}\n`);
      loadServerEnv(cwd);
      configureHttpProxy();
      expect(await (await fetch("http://proxy-target.invalid")).text()).toBe("from-env");
      expect(proxy.targets).toEqual(["proxy-target.invalid:80"]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("forwards POST bodies and delivers streaming data before the response ends", async () => {
    let finishResponse: (() => void) | undefined;
    const origin = await listen(createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${req.method} ${Buffer.concat(chunks).toString()}\n\n`);
      // Ending is controlled by the reader: buffering the entire response would hang.
      finishResponse = () => res.end("data: [DONE]\n\n");
    }));
    const proxy = await startProxy(origin);
    vi.stubEnv("http_proxy", proxy.url);
    configureHttpProxy();
    const response = await fetch("http://proxy-target.invalid/stream", {
      method: "POST",
      body: "hello",
      signal: AbortSignal.timeout(2000),
    });
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("data: POST hello\n\n");
    finishResponse!();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: [DONE]\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("propagates cancellation while waiting for the proxied response", async () => {
    let requestStarted: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const origin = await listen(createServer(() => requestStarted()));
    const proxy = await startProxy(origin);
    vi.stubEnv("http_proxy", proxy.url);
    configureHttpProxy();
    const controller = new AbortController();
    const result = fetch("http://proxy-target.invalid", { signal: controller.signal });
    const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
    await started;
    controller.abort();
    await rejected;
  });

  it("does not silently connect directly when the proxy is unavailable", async () => {
    let directRequests = 0;
    const origin = await listen(createServer((_req, res) => {
      directRequests += 1;
      res.end("direct");
    }));
    const unavailable = createServer();
    const proxyUrl = await listen(unavailable);
    await new Promise<void>((resolve) => unavailable.close(() => resolve()));
    vi.stubEnv("http_proxy", proxyUrl);
    configureHttpProxy();
    await expect(fetch(origin, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
    expect(directRequests).toBe(0);
  });

  it("keeps HTTP direct when only https_proxy is configured", async () => {
    const origin = await listen(createServer((_req, res) => res.end("direct")));
    const proxy = await startProxy(origin);
    vi.stubEnv("https_proxy", proxy.url);
    configureHttpProxy();
    expect(await (await fetch(origin)).text()).toBe("direct");
    expect(proxy.targets).toEqual([]);
  });

  it("resolves the current user directly from Console when the proxy rejects internal traffic", async () => {
    const consoleMethods: string[] = [];
    const origin = await listen(createServer(async (req, res) => {
      if (req.headers.authorization !== "$USER_AUTHORIZATION") {
        res.writeHead(401).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rpc = JSON.parse(Buffer.concat(chunks).toString());
      consoleMethods.push(rpc.method);
      const result = rpc.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: {} }
        : {
            isError: false,
            content: [],
            structuredContent: { user_id: 42, nick_name: "proxy-test" },
          };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
    }));
    const proxyTargets: string[] = [];
    const rejectingProxy = createServer();
    rejectingProxy.on("connect", (req, socket) => {
      proxyTargets.push(req.url!);
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    });
    vi.stubEnv("HTTP_PROXY", await listen(rejectingProxy));
    vi.stubEnv("NO_PROXY", ".svc,.svc.cluster.local");
    vi.stubEnv("COPILOT_CONSOLE_BASE_URL", origin);
    configureHttpProxy();

    const resolver = new AuthSubjectResolver(new RainbondMcpClient({ baseUrl: origin }));
    await expect(resolver.resolveUserJwtSubject({
      mode: "user_jwt",
      authorization: "$USER_AUTHORIZATION",
      sourceSystem: "rainbond-ui",
      teamName: "console-proxy-regression",
    })).resolves.toMatchObject({ userId: "42", username: "proxy-test" });
    expect(consoleMethods).toEqual(["initialize", "tools/call"]);
    expect(proxyTargets).toEqual([]);

    await expect(fetch("http://external-model.invalid")).rejects.toThrow();
    expect(proxyTargets).toEqual(["external-model.invalid:80"]);

    // Direct routing must still preserve Console's own authentication checks.
    await expect(new RainbondMcpClient({ baseUrl: origin }).initialize())
      .rejects.toThrow("Rainbond MCP request failed with status 401");
  });

  it("only excludes the Console port and preserves configured no_proxy entries", async () => {
    const origin = await listen(createServer((_req, res) => res.end("console")));
    const other = await listen(createServer((_req, res) => res.end("direct")));
    const proxy = await startProxy(origin);
    vi.stubEnv("http_proxy", proxy.url);
    vi.stubEnv("COPILOT_CONSOLE_BASE_URL", `${origin}/`);
    vi.stubEnv("no_proxy", new URL(other).host);
    configureHttpProxy();
    expect(await (await fetch(origin)).text()).toBe("console");
    expect(await (await fetch(other)).text()).toBe("direct");
    expect(proxy.targets).toEqual([]);

    const model = await listen(createServer((_req, res) => res.end("model-direct")));
    expect(await (await fetch(model)).text()).toBe("console");
    expect(proxy.targets).toEqual([new URL(model).host]);
  });

  it.each(["no_proxy", "NO_PROXY"])("bypasses matched hosts in %s", async (name) => {
    const origin = await listen(createServer((_req, res) => res.end("ok")));
    const proxy = await startProxy(origin);
    vi.stubEnv("http_proxy", proxy.url);
    vi.stubEnv(name, "localhost,127.0.0.1");
    configureHttpProxy();
    expect(await (await fetch(origin)).text()).toBe("ok");
    expect(proxy.targets).toEqual([]);
    expect(await (await fetch("http://proxy-target.invalid")).text()).toBe("ok");
    expect(proxy.targets).toEqual(["proxy-target.invalid:80"]);
  });

  it.each(["*", ".0.0.1", "*.0.0.1"])("supports no_proxy=%s", async (noProxy) => {
    const origin = await listen(createServer((_req, res) => res.end("direct")));
    const proxy = await startProxy(origin);
    vi.stubEnv("http_proxy", proxy.url);
    vi.stubEnv("no_proxy", noProxy);
    configureHttpProxy();
    expect(await (await fetch(origin)).text()).toBe("direct");
    expect(proxy.targets).toEqual([]);
  });

  it("prefers lowercase no_proxy and honors port-specific exclusions", async () => {
    const origin = await listen(createServer((_req, res) => res.end("direct")));
    const otherOrigin = await listen(createServer((_req, res) => res.end("other")));
    const proxy = await startProxy(origin);
    vi.stubEnv("http_proxy", proxy.url);
    vi.stubEnv("no_proxy", new URL(origin).host);
    vi.stubEnv("NO_PROXY", "*");
    configureHttpProxy();
    expect(await (await fetch(origin)).text()).toBe("direct");
    expect(proxy.targets).toEqual([]);
    expect(await (await fetch(otherOrigin)).text()).toBe("direct");
    expect(proxy.targets).toEqual([new URL(otherOrigin).host]);
  });

  it.each(["not-a-url", "socks5://127.0.0.1:1080", "http://[invalid"])(
    "rejects an invalid proxy without including its value in the error",
    (proxy) => {
      vi.stubEnv("https_proxy", proxy);
      expect(() => configureHttpProxy()).toThrow(
        "Invalid https_proxy/HTTPS_PROXY: expected an http:// or https:// URL"
      );
      expect(getGlobalDispatcher()).toBe(originalDispatcher);
    }
  );

  it("rejects an invalid Console address without exposing its value", () => {
    vi.stubEnv("http_proxy", "http://127.0.0.1:3128");
    vi.stubEnv("COPILOT_CONSOLE_BASE_URL", "not-a-console-url");
    expect(() => configureHttpProxy()).toThrow(
      "Invalid COPILOT_CONSOLE_BASE_URL: expected an http:// or https:// URL"
    );
    expect(getGlobalDispatcher()).toBe(originalDispatcher);
  });
});
