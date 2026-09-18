import { describe, expect, it } from "vitest";
import { createInMemoryKubeCredentialStore } from "../../stores/kube-credential-store.js";
import { DBKubeCredentialProvider } from "./db-kube-credential-provider.js";

const crypto = {
  encrypt: (value?: string) => value ?? null,
  decrypt: (value?: string) => value ?? undefined,
};

describe("DBKubeCredentialProvider profile selection", () => {
  it("selects readonly credentials and never falls back to ops", async () => {
    const store = createInMemoryKubeCredentialStore();
    await store.upsert({
      tenantId: "t1",
      enterpriseId: "e1",
      regionName: "r1",
      contextId: "r1",
      clusterServer: "https://ops.example",
      source: "bootstrap",
      credentialProfile: "ops",
    });
    const provider = new DBKubeCredentialProvider({
      tenantId: "t1",
      enterpriseId: "e1",
      store,
      crypto,
      requiredProfile: "readonly",
    });

    await expect(provider.getClient("r1")).rejects.toThrowError(
      "readonly_credential_unavailable"
    );

    await store.upsert({
      tenantId: "t1",
      enterpriseId: "e1",
      regionName: "r1",
      contextId: "r1:readonly",
      clusterServer: "https://readonly.example",
      source: "bootstrap",
      credentialProfile: "readonly",
    });
    const client = await provider.getClient("r1:readonly");
    expect(client.contextId).toBe("r1:readonly");
  });

  it("keeps ops and readonly records for the same region", async () => {
    const store = createInMemoryKubeCredentialStore();
    for (const credentialProfile of ["ops", "readonly"] as const) {
      await store.upsert({
        tenantId: "t1",
        enterpriseId: "e1",
        regionName: "r1",
        contextId: "shared-context",
        clusterServer: `https://${credentialProfile}.example`,
        source: "bootstrap",
        credentialProfile,
      });
    }
    await expect(store.list("t1")).resolves.toHaveLength(2);
    await expect(
      store.getActiveByContext({
        tenantId: "t1",
        contextId: "shared-context",
        credentialProfile: "readonly",
      })
    ).resolves.toMatchObject({ credentialProfile: "readonly" });
  });
});
