import { describe, expect, it } from "vitest";
import { buildProjectProfile } from "./project-profiler.js";
import type { FetchedRepo, ProjectProfile } from "./types.js";

function repo(files: Array<[string, string]>, tree?: string[]): FetchedRepo {
  return {
    files: files.map(([path, content]) => ({ path, content })),
    tree: tree ?? files.map(([p]) => p),
    truncated: false,
  };
}

function asProfile(r: ReturnType<typeof buildProjectProfile>): ProjectProfile {
  if (!r.ok) {
    throw new Error(`expected ok profile, got failure: ${r.reason}`);
  }
  return r;
}

describe("buildProjectProfile", () => {
  it("fails with no_manifest when no manifest files fetched", () => {
    const r = buildProjectProfile(repo([]));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no_manifest");
  });

  it("profiles a single Go service from go.mod + Dockerfile (ports from EXPOSE)", () => {
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["go.mod", "module example.com/api\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.9.1\n"],
          ["Dockerfile", "FROM golang:1.22\nEXPOSE 8080\nCMD [\"./server\"]\n"],
        ])
      )
    );
    expect(r.layout).toBe("single");
    expect(r.topologySource).toBe("none");
    expect(r.services).toHaveLength(1);
    const svc = r.services[0];
    expect(svc.language).toBe("go");
    expect(svc.languageVersion).toBe("1.22");
    expect(svc.framework).toBe("gin");
    expect(svc.dockerfile).toBe(true);
    expect(svc.ports).toEqual([8080]); // 来自 Dockerfile EXPOSE
    expect(svc.startHint).toBe("./server");
    expect(r.confidenceScore).toBeGreaterThanOrEqual(80);
    expect(r.confidenceBreakdown.services[0]).toMatchObject({
      service: "app",
      score: expect.any(Number),
      evidence: expect.arrayContaining(["build signal: go.mod", "dockerfile"]),
    });
    expect(r.readinessGate.ready).toBe(true);
    expect(r.readinessGate.blockers).toEqual([]);
  });

  it("leaves ports empty as a warning, not a readiness blocker", () => {
    const r = asProfile(
      buildProjectProfile(repo([["go.mod", "module x\n\ngo 1.21\n"]]))
    );
    expect(r.services[0].ports).toEqual([]); // 未知值纪律：不编默认
    expect(r.readinessGate.ready).toBe(true);
    expect(r.readinessGate.blockers).toEqual([]);
    expect(r.readinessGate.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          service: "app",
          code: "missing_ports",
          severity: "warning",
        }),
      ])
    );
  });

  it("uses compose as topology source and enriches build services with language", () => {
    const compose = `
services:
  api:
    build:
      context: backend
    ports:
      - 8000:8000
    depends_on:
      - db
  db:
    image: postgres:16
    ports:
      - 5432:5432
    volumes:
      - pg:/var/lib/postgresql/data
`;
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["docker-compose.yml", compose],
          ["backend/requirements.txt", "fastapi==0.110\npsycopg2-binary==2.9\n"],
        ])
      )
    );
    expect(r.topologySource).toBe("compose");
    expect(r.layout).toBe("monorepo");
    const api = r.services.find((s) => s.name === "api")!;
    expect(api.deployKind).toBe("source");
    expect(api.subdir).toBe("backend");
    expect(api.language).toBe("python"); // 用子目录 manifest 富化
    expect(api.framework).toBe("fastapi");
    expect(api.ports).toEqual([8000]); // compose 权威端口，未被覆盖
    expect(api.runtimeDeps).toContain("postgres(推测自 psycopg2/asyncpg)");
    const db = r.services.find((s) => s.name === "db")!;
    expect(db.deployKind).toBe("image");
    expect(db.image).toBe("postgres:16");
    expect(db.volumes).toEqual([{ path: "/var/lib/postgresql/data", kind: "named" }]);
  });

  it("routes profile-gated compose services to optionalServices and excludes them from readiness", () => {
    const compose = `
services:
  api:
    image: app/api:1.0
    depends_on:
      - redis
      - db_postgres
  redis:
    image: redis:6-alpine
    expose:
      - 6379
  db_postgres:
    image: postgres:15-alpine
    profiles:
      - postgresql
    ports:
      - "\${EXPOSE_PG:-5432}:5432"
  nginx:
    image: nginx:latest
    ports:
      - "\${EXPOSE_NGINX_PORT:-80}:\${NGINX_PORT:-80}"
      - "\${EXPOSE_NGINX_SSL_PORT:-443}:\${NGINX_SSL_PORT:-443}"
`;
    const r = asProfile(
      buildProjectProfile(repo([["docker-compose.yaml", compose]]))
    );
    // 激活服务只有 api / redis / nginx
    expect(r.services.map((s) => s.name).sort()).toEqual([
      "api",
      "nginx",
      "redis",
    ]);
    // 可选服务摘要包含 db_postgres
    expect(r.optionalServices?.map((s) => s.name)).toEqual(["db_postgres"]);
    // redis 端口来自 expose
    expect(r.services.find((s) => s.name === "redis")!.ports).toEqual([6379]);
    // nginx 端口插值出 [80, 443]
    expect(r.services.find((s) => s.name === "nginx")!.ports).toEqual([80, 443]);
    // api 的 depends_on 裁掉 db_postgres（profile 门控）
    expect(r.services.find((s) => s.name === "api")!.dependsOn).toEqual([
      "redis",
    ]);
    // 顶层 notes 提示可选服务
    expect(r.notes.some((n) => n.includes("profile 门控的可选服务"))).toBe(true);
    // readiness 只算激活服务，无 blockers
    expect(r.readinessGate.blockers).toEqual([]);
  });

  it("activates compose services via COMPOSE_PROFILES from env files and notes it at top level", () => {
    const compose = `
services:
  api:
    image: app/api:1.0
    depends_on:
      - redis
      - db_postgres
      - db_mysql
      - weaviate
  redis:
    image: redis:6-alpine
  db_postgres:
    image: postgres:15-alpine
    profiles:
      - postgresql
    ports:
      - 5432:5432
  db_mysql:
    image: mysql:8.0
    profiles:
      - mysql
    ports:
      - 3306:3306
  weaviate:
    image: semitechnologies/weaviate:1.19
    profiles:
      - weaviate
    ports:
      - 8080:8080
`;
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["docker-compose.yaml", compose],
          [
            ".env.example",
            "COMPOSE_PROFILES=${VECTOR_STORE:-weaviate},${DB_TYPE:-postgresql},collaboration\n",
          ],
        ])
      )
    );
    // weaviate + postgresql 激活，db_mysql 仍可选
    expect(r.services.map((s) => s.name).sort()).toEqual([
      "api",
      "db_postgres",
      "redis",
      "weaviate",
    ]);
    expect(r.optionalServices?.map((s) => s.name)).toEqual(["db_mysql"]);
    // 激活服务的 depends_on 边保留
    const api = r.services.find((s) => s.name === "api")!;
    expect(api.dependsOn.sort()).toEqual([
      "db_postgres",
      "redis",
      "weaviate",
    ]);
    expect(api.dependsOn).not.toContain("db_mysql");
    // 顶层 notes 含 COMPOSE_PROFILES 激活说明
    expect(
      r.notes.some(
        (n) =>
          n.includes("COMPOSE_PROFILES") &&
          n.includes("weaviate") &&
          n.includes("postgresql") &&
          n.includes("collaboration")
      )
    ).toBe(true);
  });

  it("prefers .env values over .env.example for compose interpolation", () => {
    const compose = `
services:
  nginx:
    image: nginx:latest
    ports:
      - "\${HOST_PORT:-80}:\${NGINX_PORT}"
`;
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["docker-compose.yaml", compose],
          [".env", "NGINX_PORT=8888\n"],
          [".env.example", "NGINX_PORT=80\n"],
        ])
      )
    );
    const nginx = r.services.find((s) => s.name === "nginx")!;
    expect(nginx.ports).toEqual([8888]); // .env 优先
  });

  it("prefers rainbond.app.json over compose as topology truth", () => {
    const rbd = JSON.stringify({
      components: [
        { name: "mysql", role: "database", image: "mysql:8.0", port: 3306, env: { MYSQL_DATABASE: "c" } },
        {
          name: "api",
          role: "service",
          code_from: "git",
          git_url: "https://github.com/foo/bar.git",
          port: 8787,
          env: { PORT: "8787" },
          depends_on: ["mysql"],
        },
      ],
    });
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["rainbond.app.json", rbd],
          ["docker-compose.yml", "services:\n  other:\n    image: nginx\n"],
        ])
      )
    );
    expect(r.topologySource).toBe("rainbond.app.json");
    const names = r.services.map((s) => s.name).sort();
    expect(names).toEqual(["api", "mysql"]);
    const api = r.services.find((s) => s.name === "api")!;
    expect(api.deployKind).toBe("source");
    expect(api.ports).toEqual([8787]);
    expect(api.dependsOn).toEqual(["mysql"]);
    expect(api.envKeys).toContain("PORT");
  });

  it("blocks readiness when compose has a service without image or build evidence", () => {
    const compose = `
services:
  mystery:
    environment:
      FOO: bar
`;
    const r = asProfile(buildProjectProfile(repo([["docker-compose.yml", compose]])));
    expect(r.services[0]).toMatchObject({
      name: "mystery",
      deployKind: "unknown",
      image: null,
    });
    expect(r.readinessGate.ready).toBe(false);
    expect(r.confidenceScore).toBeLessThan(r.readinessGate.minimumConfidenceScore);
    expect(r.readinessGate.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          service: "mystery",
          code: "missing_deploy_kind",
          severity: "blocking",
        }),
      ])
    );
  });

  it("blocks readiness when a source service has no usable source location", () => {
    const rbd = JSON.stringify({
      components: [{ name: "api", role: "service", code_from: "git" }],
    });
    const r = asProfile(buildProjectProfile(repo([["rainbond.app.json", rbd]])));
    const api = r.services[0];
    expect(api.deployKind).toBe("source");
    expect(api.subdir).toBe("");
    expect(api.buildSignal).toBe("rainbond.app.json");
    expect(r.readinessGate.ready).toBe(false);
    expect(r.readinessGate.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          service: "api",
          code: "missing_source_location",
          severity: "blocking",
        }),
      ])
    );
  });
});

describe("buildProjectProfile compose_file_path selection", () => {
  const DEV_COMPOSE = `services:
  app:
    build: .
    ports:
      - "3000:3000"
`;
  const PROD_COMPOSE = `services:
  web:
    image: chatwoot/chatwoot:latest
    ports:
      - "3000:3000"
  postgres:
    image: pgvector/pgvector:pg16
`;

  it("prefers the explicitly requested compose file over the root default", () => {
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["docker-compose.yml", DEV_COMPOSE],
          ["docker-compose.production.yaml", PROD_COMPOSE],
        ]),
        { composeFilePath: "docker-compose.production.yaml" }
      )
    );
    expect(r.topologySource).toBe("compose");
    expect(r.services.map((s) => s.name).sort()).toEqual(["postgres", "web"]);
    expect(r.notes.join("\n")).toContain("docker-compose.production.yaml");
  });

  it("falls back with a note when the requested compose file is absent", () => {
    const r = asProfile(
      buildProjectProfile(
        repo([["docker-compose.yml", DEV_COMPOSE]]),
        { composeFilePath: "deploy/docker-compose.prod.yaml" }
      )
    );
    expect(r.services.map((s) => s.name)).toEqual(["app"]);
    expect(r.notes.join("\n")).toContain("未在仓库中找到用户指定的 compose 文件");
  });

  it("lists other compose variants in notes when none is explicitly requested", () => {
    const r = asProfile(
      buildProjectProfile(
        repo([
          ["docker-compose.yml", DEV_COMPOSE],
          ["docker-compose.production.yaml", PROD_COMPOSE],
        ])
      )
    );
    expect(r.services.map((s) => s.name)).toEqual(["app"]);
    expect(r.notes.join("\n")).toContain("docker-compose.production.yaml");
    expect(r.notes.join("\n")).toContain("compose_file_path");
  });

  it("explicit compose file overrides rainbond.app.json topology", () => {
    const r = asProfile(
      buildProjectProfile(
        repo([
          [
            "rainbond.app.json",
            JSON.stringify({ services: [{ name: "legacy", deployKind: "source" }] }),
          ],
          ["docker-compose.production.yaml", PROD_COMPOSE],
        ]),
        { composeFilePath: "docker-compose.production.yaml" }
      )
    );
    expect(r.topologySource).toBe("compose");
    expect(r.services.map((s) => s.name).sort()).toEqual(["postgres", "web"]);
  });
});
