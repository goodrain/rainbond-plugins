import { describe, expect, it } from "vitest";
import {
  createKubeSecretCrypto,
  resolveCredentialEncryptionKeySource,
} from "./kube-secret-crypto.js";

describe("credential encryption key compatibility", () => {
  it("reports the shared and legacy key sources without exposing key material", () => {
    expect(resolveCredentialEncryptionKeySource({})).toBeNull();
    expect(
      resolveCredentialEncryptionKeySource({
        COPILOT_KUBE_CREDENTIAL_KEY: "legacy-secret",
      })
    ).toBe("legacy");
    expect(
      resolveCredentialEncryptionKeySource({
        COPILOT_CREDENTIAL_ENCRYPTION_KEY: "shared-secret",
        COPILOT_KUBE_CREDENTIAL_KEY: "legacy-secret",
      })
    ).toBe("shared");
  });

  it("writes with the shared key and still decrypts legacy Kubernetes ciphertext", () => {
    const legacy = createKubeSecretCrypto({
      COPILOT_KUBE_CREDENTIAL_KEY: "legacy-kube-key",
    });
    const legacyCiphertext = legacy.encrypt("existing-kubeconfig")!;
    const shared = createKubeSecretCrypto({
      COPILOT_CREDENTIAL_ENCRYPTION_KEY: "shared-key",
      COPILOT_KUBE_CREDENTIAL_KEY: "legacy-kube-key",
    });

    expect(shared.decrypt(legacyCiphertext)).toBe("existing-kubeconfig");
    const newCiphertext = shared.encrypt("new-feishu-secret")!;
    expect(
      createKubeSecretCrypto({
        COPILOT_CREDENTIAL_ENCRYPTION_KEY: "shared-key",
      }).decrypt(newCiphertext)
    ).toBe("new-feishu-secret");
    expect(() => legacy.decrypt(newCiphertext)).toThrow();
  });
});
