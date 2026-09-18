import { mkdir, readFile, writeFile } from "node:fs/promises";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

export async function resolvePlatformId(options: {
  explicitPlatformId?: string;
  dataDir: string;
}): Promise<string> {
  if (options.explicitPlatformId) {
    return options.explicitPlatformId;
  }

  const filePath = path.join(options.dataDir, "platform-id");
  try {
    const existing = (await readFile(filePath, "utf8")).trim();
    if (existing) return existing;
  } catch {
    // create below
  }

  const generated = `rbt_${randomBytes(16).toString("hex")}`;
  await mkdir(options.dataDir, { recursive: true });
  await writeFile(filePath, `${generated}\n`, "utf8");
  return generated;
}

export function resolvePlatformIdSync(options: {
  explicitPlatformId?: string;
  dataDir: string;
}): string {
  if (options.explicitPlatformId) {
    return options.explicitPlatformId;
  }

  const filePath = path.join(options.dataDir, "platform-id");
  try {
    const existing = readFileSync(filePath, "utf8").trim();
    if (existing) return existing;
  } catch {
    // create below
  }

  const generated = `rbt_${randomBytes(16).toString("hex")}`;
  mkdirSync(options.dataDir, { recursive: true });
  writeFileSync(filePath, `${generated}\n`, "utf8");
  return generated;
}

export function resolveInstallIdSync(options: {
  explicitInstallId?: string;
  dataDir: string;
}): string {
  if (options.explicitInstallId) {
    return options.explicitInstallId;
  }

  const filePath = path.join(options.dataDir, "install-id");
  try {
    const existing = readFileSync(filePath, "utf8").trim();
    if (existing) return existing;
  } catch {
    // create below
  }

  const generated = `rbi_${randomBytes(16).toString("hex")}`;
  try {
    mkdirSync(options.dataDir, { recursive: true });
    writeFileSync(filePath, `${generated}\n`, "utf8");
    return generated;
  } catch {
    return generated;
  }
}
