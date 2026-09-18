import { describe, expect, it } from "vitest";
import { createInMemoryKubeCredentialStore } from "../../stores/kube-credential-store.js";
import { importKubeconfig } from "./kubeconfig-importer.js";

const crypto = {
  encrypt: (value?: string | null) => (value ? `encrypted:${value}` : null),
  decrypt: (value?: string | null) => value || undefined,
};

function kubeconfig(context: string): string {
  return [
    "apiVersion: v1",
    "kind: Config",
    "clusters:",
    "- name: cluster",
    "  cluster:",
    "    server: https://kubernetes.example",
    "users:",
    "- name: user",
    "  user:",
    "    token: secret-token",
    "contexts:",
    `- name: ${context}`,
    "  context:",
    "    cluster: cluster",
    "    user: user",
    "current-context: ignored",
  ].join("\n");
}

describe("kubeconfig credential profiles", () => {
  it("defaults historical imports to ops and returns only a safe profile summary", async () => {
    const store = createInMemoryKubeCredentialStore();
    const result = await importKubeconfig({
      store,
      crypto,
      data: {
        tenantId: "t1",
        enterpriseId: "e1",
        regionName: "r1",
        kubeconfig: kubeconfig("r1"),
        source: "bootstrap",
      },
    });
    expect(result).toEqual([
      expect.objectContaining({
        context_id: "r1",
        credential_profile: "ops",
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("secret-token");
    await expect(store.list("t1")).resolves.toEqual([
      expect.objectContaining({ credentialProfile: "ops" }),
    ]);
  });

  it("requires readonly context to be region_name:readonly", async () => {
    const store = createInMemoryKubeCredentialStore();
    await expect(
      importKubeconfig({
        store,
        crypto,
        data: {
          tenantId: "t1",
          enterpriseId: "e1",
          regionName: "r1",
          credentialProfile: "readonly",
          kubeconfig: kubeconfig("forged-context"),
          source: "bootstrap",
        },
      })
    ).rejects.toThrowError("readonly kubeconfig context must match region_name:readonly");

    await expect(
      importKubeconfig({
        store,
        crypto,
        data: {
          tenantId: "t1",
          enterpriseId: "e1",
          regionName: "r1",
          credentialProfile: "readonly",
          kubeconfig: kubeconfig("r1:readonly"),
          source: "bootstrap",
        },
      })
    ).resolves.toEqual([
      expect.objectContaining({ credential_profile: "readonly" }),
    ]);
  });
});
