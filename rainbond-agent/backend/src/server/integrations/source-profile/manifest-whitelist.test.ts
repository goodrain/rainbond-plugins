import { describe, expect, it } from "vitest";
import { isManifestPath } from "./manifest-whitelist.js";

describe("isManifestPath compose variants", () => {
  it.each([
    "docker-compose.production.yaml",
    "docker-compose.prod.yml",
    "compose.override.yaml",
    "deploy/docker-compose.production.yaml",
  ])("matches %s", (path) => {
    expect(isManifestPath(path)).toBe(true);
  });

  it.each([
    "docker-compose.md",
    "compose.json",
    "src/composer.lock",
    "node_modules/docker-compose.production.yaml",
  ])("rejects %s", (path) => {
    expect(isManifestPath(path)).toBe(false);
  });
});
