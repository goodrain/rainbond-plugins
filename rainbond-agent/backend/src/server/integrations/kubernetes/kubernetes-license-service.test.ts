import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { KubeCredentialProvider } from "./kube-credential-provider.js";
import {
  KubernetesLicenseService,
  serializeLicenseSigningPayload,
  type RainbondLicenseToken,
} from "./kubernetes-license-service.js";

const NOW_SECONDS = 1_800_000_000;

function createFixture() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const baseToken: RainbondLicenseToken = {
    code: "license-code",
    enterprise_id: "enterprise-1",
    cluster_id: "cluster-1",
    company: "Rainbond",
    contact: "admin",
    tier: "enterprise",
    plugin_mapping: {},
    plugin_names: {},
    start_at: NOW_SECONDS - 60,
    expire_at: NOW_SECONDS + 3600,
    subscribe_until: NOW_SECONDS + 7200,
    cluster_limit: 3,
    node_limit: 10,
    memory_limit: 1024,
    cpu_limit: 100,
    access_key: "not-returned",
    signature: "",
  };
  const signToken = (patch: Partial<RainbondLicenseToken> = {}) => {
    const token = { ...baseToken, ...patch, signature: "" };
    return {
      ...token,
      signature: sign(
        "RSA-SHA256",
        Buffer.from(serializeLicenseSigningPayload(token)),
        privateKey
      ).toString("base64"),
    };
  };
  return { publicKeyPem, signToken };
}

function providerFor(tokens: Record<string, RainbondLicenseToken>): KubeCredentialProvider {
  return {
    listContexts: vi.fn(async () =>
      Object.keys(tokens).map((contextId) => ({
        contextId,
        name: contextId,
        clusterName: contextId,
        current: false,
      }))
    ),
    validateContext: vi.fn(),
    getClient: vi.fn(async (contextId: string) => ({
      contextId,
      request: vi.fn(async () => ({
        data: { license: JSON.stringify(tokens[contextId]) },
      })),
    })),
  };
}

describe("KubernetesLicenseService", () => {
  it("accepts a correctly signed same-enterprise license", async () => {
    const fixture = createFixture();
    const service = new KubernetesLicenseService({
      credentialProvider: providerFor({ prod: fixture.signToken() }),
      enterpriseId: "enterprise-1",
      publicKeyPem: fixture.publicKeyPem,
      now: () => new Date(NOW_SECONDS * 1000),
    });

    await expect(service.checkContext("prod")).resolves.toMatchObject({
      allowed: true,
      state: "valid",
      regionName: "prod",
    });
    await expect(service.hasAnyLicensedContext()).resolves.toBe(true);
  });

  it.each([
    ["expired", { expire_at: NOW_SECONDS - 1 }, "expired"],
    ["not yet valid", { start_at: NOW_SECONDS + 1 }, "not_yet_valid"],
    ["other enterprise", { enterprise_id: "enterprise-2" }, "enterprise_mismatch"],
  ] as const)("rejects %s licenses", async (_name, patch, state) => {
    const fixture = createFixture();
    const service = new KubernetesLicenseService({
      credentialProvider: providerFor({ prod: fixture.signToken(patch) }),
      enterpriseId: "enterprise-1",
      publicKeyPem: fixture.publicKeyPem,
      now: () => new Date(NOW_SECONDS * 1000),
    });

    await expect(service.checkContext("prod")).resolves.toMatchObject({
      allowed: false,
      state,
    });
  });

  it("rejects a token changed after signing", async () => {
    const fixture = createFixture();
    const token = fixture.signToken();
    token.node_limit = 999;
    const service = new KubernetesLicenseService({
      credentialProvider: providerFor({ prod: token }),
      enterpriseId: "enterprise-1",
      publicKeyPem: fixture.publicKeyPem,
      now: () => new Date(NOW_SECONDS * 1000),
    });

    await expect(service.checkContext("prod")).resolves.toMatchObject({
      allowed: false,
      state: "invalid_signature",
    });
  });

  it("keeps license decisions isolated by context", async () => {
    const fixture = createFixture();
    const provider = providerFor({
      licensed: fixture.signToken(),
      expired: fixture.signToken({ expire_at: NOW_SECONDS - 1 }),
    });
    const service = new KubernetesLicenseService({
      credentialProvider: provider,
      enterpriseId: "enterprise-1",
      publicKeyPem: fixture.publicKeyPem,
      now: () => new Date(NOW_SECONDS * 1000),
      cacheTtlMs: 60_000,
    });

    await expect(service.hasAnyLicensedContext()).resolves.toBe(true);
    await expect(service.checkContext("expired")).resolves.toMatchObject({
      allowed: false,
      state: "expired",
    });
    await service.checkContext("licensed");
    await service.checkContext("licensed");
    expect(provider.getClient).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the ConfigMap cannot be read", async () => {
    const provider: KubeCredentialProvider = {
      listContexts: vi.fn(async () => [{
        contextId: "prod",
        name: "prod",
        clusterName: "prod",
        current: true,
      }]),
      validateContext: vi.fn(),
      getClient: vi.fn(async () => {
        throw new Error("private Kubernetes error");
      }),
    };
    const fixture = createFixture();
    const service = new KubernetesLicenseService({
      credentialProvider: provider,
      enterpriseId: "enterprise-1",
      publicKeyPem: fixture.publicKeyPem,
    });

    await expect(service.checkContext("prod")).resolves.toEqual(
      expect.objectContaining({ allowed: false, state: "unavailable" })
    );
  });
});
