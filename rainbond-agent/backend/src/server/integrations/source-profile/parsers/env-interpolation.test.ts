import { describe, expect, it } from "vitest";
import { interpolate, parseEnvFile } from "./env-interpolation.js";

describe("parseEnvFile", () => {
  it("parses KEY=VALUE lines, ignores comments and blanks", () => {
    const env = parseEnvFile(
      "# comment\n\nFOO=bar\nNGINX_PORT=8080\n  BAZ = qux \nexport QUUX=1\n"
    );
    expect(env.get("FOO")).toBe("bar");
    expect(env.get("NGINX_PORT")).toBe("8080");
    expect(env.get("BAZ")).toBe("qux");
    // export 前缀剥离
    expect(env.get("QUUX")).toBe("1");
  });

  it("strips surrounding single/double quotes", () => {
    const env = parseEnvFile(`A="hello"\nB='world'\nC=no-quotes\n`);
    expect(env.get("A")).toBe("hello");
    expect(env.get("B")).toBe("world");
    expect(env.get("C")).toBe("no-quotes");
  });

  it("keeps the value containing = signs intact", () => {
    const env = parseEnvFile("DSN=postgres://u:p@h/db?a=b\n");
    expect(env.get("DSN")).toBe("postgres://u:p@h/db?a=b");
  });
});

describe("interpolate", () => {
  const vars = new Map<string, string>([
    ["EXPOSE_NGINX_PORT", "8080"],
    ["EMPTY", ""],
  ]);

  it("returns the string unchanged when no placeholder", () => {
    expect(interpolate("80:80", vars)).toBe("80:80");
  });

  it("substitutes ${VAR} from the env map", () => {
    expect(interpolate("${EXPOSE_NGINX_PORT}", vars)).toBe("8080");
  });

  it("uses default for ${VAR:-default} when var is missing", () => {
    expect(interpolate("${NGINX_PORT:-80}", vars)).toBe("80");
  });

  it("uses default for ${VAR:-default} when var is empty (:- treats empty as unset)", () => {
    expect(interpolate("${EMPTY:-fallback}", vars)).toBe("fallback");
  });

  it("uses the var for ${VAR-default} but only falls back when var is unset, not empty", () => {
    // VAR set to empty: ${VAR-default} keeps empty
    expect(interpolate("${EMPTY-fallback}", vars)).toBe("");
    // VAR unset: ${VAR-default} uses default
    expect(interpolate("${MISSING-fallback}", vars)).toBe("fallback");
  });

  it("handles the real dify nginx port spec (mix of set var and default)", () => {
    // EXPOSE_NGINX_PORT set to 8080 in vars; NGINX_PORT unset → default 80
    expect(interpolate("${EXPOSE_NGINX_PORT:-80}:${NGINX_PORT:-80}", vars)).toBe(
      "8080:80"
    );
  });

  it("handles the dify mysql volume default without leaking dirty chars", () => {
    // ${MYSQL_HOST_VOLUME:-./volumes/mysql/data}:/var/lib/mysql
    const spec = "${MYSQL_HOST_VOLUME:-./volumes/mysql/data}:/var/lib/mysql";
    expect(interpolate(spec, new Map())).toBe(
      "./volumes/mysql/data:/var/lib/mysql"
    );
  });

  it("resolves nested defaults ${A:-${B:-x}}", () => {
    expect(interpolate("${A:-${B:-x}}", new Map())).toBe("x");
    expect(interpolate("${A:-${B:-x}}", new Map([["B", "y"]]))).toBe("y");
  });

  it("returns null when a placeholder cannot be resolved (no default, unset)", () => {
    expect(interpolate("${UNRESOLVABLE}", new Map())).toBeNull();
  });

  it("returns null for a malformed unclosed placeholder rather than leaking braces", () => {
    expect(interpolate("${UNCLOSED:-80", new Map())).toBeNull();
  });
});
