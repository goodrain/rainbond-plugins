import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";

const PREFIX = "v1";

export type CredentialEncryptionKeySource = "shared" | "legacy";

export interface KubeSecretCrypto {
  encrypt(value?: string | null): string | null;
  decrypt(value?: string | null): string | undefined;
}

export function resolveCredentialEncryptionKeySource(
  env: Record<string, string | undefined> = process.env
): CredentialEncryptionKeySource | null {
  if (env.COPILOT_CREDENTIAL_ENCRYPTION_KEY?.trim()) return "shared";
  if (env.COPILOT_KUBE_CREDENTIAL_KEY?.trim()) return "legacy";
  return null;
}

export function createKubeSecretCrypto(
  env: Record<string, string | undefined> = process.env
): KubeSecretCrypto {
  const rawKeys = [
    env.COPILOT_CREDENTIAL_ENCRYPTION_KEY,
    env.COPILOT_KUBE_CREDENTIAL_KEY,
  ].filter((value, index, values): value is string =>
    Boolean(value && value.trim()) && values.indexOf(value) === index
  );
  if (!rawKeys.length) {
    throw new Error(
      "COPILOT_CREDENTIAL_ENCRYPTION_KEY or COPILOT_KUBE_CREDENTIAL_KEY is required to encrypt credentials"
    );
  }
  const keys = rawKeys.map(normalizeKey);
  const primaryKey = keys[0];
  return {
    encrypt(value) {
      if (!value) return null;
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", primaryKey, iv);
      const encrypted = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      return [
        PREFIX,
        iv.toString("base64url"),
        tag.toString("base64url"),
        encrypted.toString("base64url"),
      ].join(":");
    },
    decrypt(value) {
      if (!value) return undefined;
      const parts = value.split(":");
      if (parts.length !== 4 || parts[0] !== PREFIX) {
        throw new Error("Unsupported encrypted Kubernetes credential format");
      }
      const iv = Buffer.from(parts[1], "base64url");
      const tag = Buffer.from(parts[2], "base64url");
      const encrypted = Buffer.from(parts[3], "base64url");
      for (const key of keys) {
        try {
          const decipher = createDecipheriv("aes-256-gcm", key, iv);
          decipher.setAuthTag(tag);
          return Buffer.concat([
            decipher.update(encrypted),
            decipher.final(),
          ]).toString("utf8");
        } catch {
          // Try the legacy Kubernetes-specific key during rolling upgrades.
        }
      }
      throw new Error("Encrypted credential cannot be decrypted with configured keys");
    },
  };
}

function normalizeKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[a-f0-9]{64}$/i.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  try {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.length === 32) return decoded;
  } catch {
    // Fall through to passphrase derivation.
  }
  return createHash("sha256").update(trimmed).digest();
}
