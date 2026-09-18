import { describe, expect, it } from "vitest";
import { normalizeRelPath, parseCompose } from "./compose-parser.js";

describe("normalizeRelPath", () => {
  it("joins base dir with relative context and collapses ./ ../", () => {
    expect(normalizeRelPath("", "backend")).toBe("backend");
    expect(normalizeRelPath("apps", "./api")).toBe("apps/api");
    expect(normalizeRelPath("apps/api", "../web")).toBe("apps/web");
    expect(normalizeRelPath("", ".")).toBe("");
  });
});

describe("parseCompose", () => {
  const compose = `
services:
  backend:
    build:
      context: backend
      target: development
    command: npm run start-watch
    environment:
      - DATABASE_HOST=db
      - NODE_ENV=development
    ports:
      - 80:80
      - 9229:9229
    volumes:
      - ./backend/src:/code/src:ro
      - back-notused:/opt/app/node_modules
    depends_on:
      - db
  db:
    image: mariadb:10.6.4-focal
    ports:
      - 3306:3306
    volumes:
      - db-data:/var/lib/mysql
`;

  it("derives one active service per non-profile compose service", () => {
    const { services } = parseCompose(compose, "");
    expect(services.map((s) => s.name).sort()).toEqual(["backend", "db"]);
  });

  it("classifies build service as source and image service as image", () => {
    const { services } = parseCompose(compose, "");
    const backend = services.find((s) => s.name === "backend")!;
    const db = services.find((s) => s.name === "db")!;
    expect(backend.deployKind).toBe("source");
    expect(backend.subdir).toBe("backend");
    expect(backend.dockerfile).toBe(true);
    expect(db.deployKind).toBe("image");
    expect(db.image).toBe("mariadb:10.6.4-focal");
  });

  it("extracts container ports, env keys, depends_on, volumes, command", () => {
    const { services } = parseCompose(compose, "");
    const backend = services.find((s) => s.name === "backend")!;
    expect(backend.ports).toEqual([80, 9229]);
    expect(backend.envKeys).toEqual(["DATABASE_HOST", "NODE_ENV"]);
    expect(backend.dependsOn).toEqual(["db"]);
    expect(backend.startHint).toBe("npm run start-watch");
    expect(backend.volumes).toEqual([
      { path: "/code/src", kind: "bind" },
      { path: "/opt/app/node_modules", kind: "named" },
    ]);
  });

  it("resolves build context relative to the compose file's dir", () => {
    const { services } = parseCompose(compose, "examples/myapp");
    const backend = services.find((s) => s.name === "backend")!;
    expect(backend.subdir).toBe("examples/myapp/backend");
  });

  it("returns no services for non-compose or malformed yaml", () => {
    expect(parseCompose("not: a: valid: compose").services).toEqual([]);
    expect(parseCompose("foo: bar").services).toEqual([]);
  });
});

describe("parseCompose — Fix 1: profile-gated services", () => {
  const compose = `
services:
  api:
    image: app/api:1.0
    depends_on:
      - redis
      - db_postgres
      - db_mysql
  redis:
    image: redis:6-alpine
  db_postgres:
    image: postgres:15-alpine
    profiles:
      - postgresql
    ports:
      - 5432:5432
    depends_on:
      - redis
  db_mysql:
    image: mysql:8.0
    profiles:
      - mysql
    ports:
      - 3306:3306
`;

  it("keeps non-profile services in active services and routes profile ones to optionalServices", () => {
    const { services, optionalServices } = parseCompose(compose, "");
    expect(services.map((s) => s.name).sort()).toEqual(["api", "redis"]);
    expect(optionalServices.map((s) => s.name).sort()).toEqual([
      "db_mysql",
      "db_postgres",
    ]);
  });

  it("summarizes optional services compactly with profiles, ports, image, deployKind, dependsOn", () => {
    const { optionalServices } = parseCompose(compose, "");
    const pg = optionalServices.find((s) => s.name === "db_postgres")!;
    expect(pg).toEqual({
      name: "db_postgres",
      image: "postgres:15-alpine",
      deployKind: "image",
      profiles: ["postgresql"],
      ports: [5432],
      dependsOn: ["redis"],
    });
  });

  it("prunes active service's depends_on edges that point to profile-gated services", () => {
    const { services } = parseCompose(compose, "");
    const api = services.find((s) => s.name === "api")!;
    // redis is active; db_postgres/db_mysql are profile-gated → pruned
    expect(api.dependsOn).toEqual(["redis"]);
    expect(api.notes.some((n) => n.includes("可选依赖"))).toBe(true);
    expect(api.notes.some((n) => n.includes("db_postgres"))).toBe(true);
    expect(api.notes.some((n) => n.includes("db_mysql"))).toBe(true);
  });
});

describe("parseCompose — Fix 2: env interpolation", () => {
  it("interpolates ${VAR:-default} in ports without leaking dirty volume paths", () => {
    const compose = `
services:
  nginx:
    image: nginx:latest
    ports:
      - "\${EXPOSE_NGINX_PORT:-80}:\${NGINX_PORT:-80}"
      - "\${EXPOSE_NGINX_SSL_PORT:-443}:\${NGINX_SSL_PORT:-443}"
  db_mysql:
    image: mysql:8.0
    volumes:
      - \${MYSQL_HOST_VOLUME:-./volumes/mysql/data}:/var/lib/mysql
`;
    const { services } = parseCompose(compose, "");
    const nginx = services.find((s) => s.name === "nginx")!;
    expect(nginx.ports).toEqual([80, 443]); // container side after interpolation
    const mysql = services.find((s) => s.name === "db_mysql")!;
    // 容器路径来自第二段，干净，无 -./volumes...} 脏值
    expect(mysql.volumes).toEqual([
      { path: "/var/lib/mysql", kind: "bind" },
    ]);
    expect(
      mysql.volumes.some((v) => v.path.includes("}") || v.path.includes("./volumes"))
    ).toBe(false);
  });

  it("prefers .env over .env.example for variable values", () => {
    const compose = `
services:
  nginx:
    image: nginx:latest
    ports:
      - "\${HOST_PORT:-80}:\${NGINX_PORT}"
`;
    const env = new Map<string, string>();
    const { services } = parseCompose(compose, "", {
      env: new Map([["NGINX_PORT", "8888"]]),
    });
    void env;
    const nginx = services.find((s) => s.name === "nginx")!;
    expect(nginx.ports).toEqual([8888]);
  });

  it("skips a port entry when interpolation is unresolvable (no default, unset var)", () => {
    const compose = `
services:
  svc:
    image: x
    ports:
      - "\${UNSET_HOST}:\${UNSET_CONTAINER}"
      - "9000:9000"
`;
    const { services } = parseCompose(compose, "");
    const svc = services[0];
    expect(svc.ports).toEqual([9000]); // 第一条丢弃，宁缺勿错
  });

  it("drops a volume entry with unresolvable container path and notes it", () => {
    const compose = `
services:
  svc:
    image: x
    volumes:
      - ./data:\${UNRESOLVABLE_TARGET}
      - ./ok:/var/data
`;
    const { services } = parseCompose(compose, "");
    const svc = services[0];
    expect(svc.volumes).toEqual([{ path: "/var/data", kind: "bind" }]);
    expect(svc.notes.some((n) => n.includes("数据卷"))).toBe(true);
  });
});

describe("parseCompose — Fix 3: expose and long/short ports syntax", () => {
  it("reads expose: list and merges with ports (deduped)", () => {
    const compose = `
services:
  redis:
    image: redis:6-alpine
    expose:
      - "6379"
      - 6380
  api:
    image: x
    ports:
      - 8080:8080
    expose:
      - 8080
      - 9090
`;
    const { services } = parseCompose(compose, "");
    const redis = services.find((s) => s.name === "redis")!;
    expect(redis.ports).toEqual([6379, 6380]);
    const api = services.find((s) => s.name === "api")!;
    expect(api.ports).toEqual([8080, 9090]); // 8080 deduped
  });

  it("handles long-syntax ports object (target/published)", () => {
    const compose = `
services:
  svc:
    image: x
    ports:
      - target: 80
        published: 8080
        protocol: tcp
`;
    const { services } = parseCompose(compose, "");
    expect(services[0].ports).toEqual([80]); // 取 target（容器侧）
  });
});

describe("parseCompose — Fix 4: depends_on long syntax + pruning", () => {
  it("reads depends_on map (long syntax with condition)", () => {
    const compose = `
services:
  api:
    image: x
    depends_on:
      db:
        condition: service_healthy
      cache:
        condition: service_started
  db:
    image: postgres
  cache:
    image: redis
`;
    const { services } = parseCompose(compose, "");
    const api = services.find((s) => s.name === "api")!;
    expect(api.dependsOn.sort()).toEqual(["cache", "db"]);
  });
});

describe("parseCompose — Fix 5: COMPOSE_PROFILES activation", () => {
  const compose = `
services:
  api:
    image: app/api:1.0
    depends_on:
      - redis
      - db_postgres
      - db_mysql
  redis:
    image: redis:6-alpine
  db_postgres:
    image: postgres:15-alpine
    profiles:
      - postgresql
    ports:
      - 5432:5432
    depends_on:
      - redis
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

  it("activates profile-gated services whose profile is in COMPOSE_PROFILES", () => {
    const env = new Map<string, string>([
      ["COMPOSE_PROFILES", "postgresql,weaviate"],
    ]);
    const { services, optionalServices, activeProfiles } = parseCompose(
      compose,
      "",
      { env }
    );
    expect(activeProfiles).toEqual(["postgresql", "weaviate"]);
    // postgres + weaviate activated, db_mysql stays optional
    expect(services.map((s) => s.name).sort()).toEqual([
      "api",
      "db_postgres",
      "redis",
      "weaviate",
    ]);
    expect(optionalServices.map((s) => s.name)).toEqual(["db_mysql"]);
  });

  it("keeps the profiles field on an activated service for traceability", () => {
    const env = new Map<string, string>([["COMPOSE_PROFILES", "postgresql"]]);
    const { services } = parseCompose(compose, "", { env });
    const pg = services.find((s) => s.name === "db_postgres")!;
    expect(pg.profiles).toEqual(["postgresql"]);
    // 激活后是完整 ServiceProfile，而非紧凑摘要
    expect(pg.deployKind).toBe("image");
    expect(pg.ports).toEqual([5432]);
  });

  it("retains depends_on edges to newly activated services (not pruned)", () => {
    const env = new Map<string, string>([
      ["COMPOSE_PROFILES", "postgresql,weaviate"],
    ]);
    const { services } = parseCompose(compose, "", { env });
    const api = services.find((s) => s.name === "api")!;
    // redis + db_postgres active; db_mysql still gated → pruned
    expect(api.dependsOn.sort()).toEqual(["db_postgres", "redis"]);
    expect(api.dependsOn).not.toContain("db_mysql");
    expect(api.notes.some((n) => n.includes("db_mysql"))).toBe(true);
    expect(api.notes.some((n) => n.includes("db_postgres"))).toBe(false);
  });

  it("falls back to current behavior (all gated → optional) when COMPOSE_PROFILES is absent", () => {
    const { services, optionalServices, activeProfiles } = parseCompose(
      compose,
      ""
    );
    expect(activeProfiles).toEqual([]);
    expect(services.map((s) => s.name).sort()).toEqual(["api", "redis"]);
    expect(optionalServices.map((s) => s.name).sort()).toEqual([
      "db_mysql",
      "db_postgres",
      "weaviate",
    ]);
  });

  it("parses comma-separated COMPOSE_PROFILES with trim, dedupe, empty filtering", () => {
    const env = new Map<string, string>([
      ["COMPOSE_PROFILES", " postgresql , , weaviate ,postgresql"],
    ]);
    const { activeProfiles } = parseCompose(compose, "", { env });
    expect(activeProfiles).toEqual(["postgresql", "weaviate"]);
  });

  it("resolves self-referential ${VAR:-default} interpolation in COMPOSE_PROFILES (dify fixture)", () => {
    // dify docker/.env.example:263 真实片段
    const env = new Map<string, string>([
      [
        "COMPOSE_PROFILES",
        "${VECTOR_STORE:-weaviate},${DB_TYPE:-postgresql},collaboration",
      ],
    ]);
    const { activeProfiles } = parseCompose(compose, "", { env });
    expect(activeProfiles).toEqual([
      "weaviate",
      "postgresql",
      "collaboration",
    ]);
  });

  it("uses the resolved env var value over the default in COMPOSE_PROFILES", () => {
    const env = new Map<string, string>([
      ["VECTOR_STORE", "qdrant"],
      ["COMPOSE_PROFILES", "${VECTOR_STORE:-weaviate},collaboration"],
    ]);
    const { activeProfiles } = parseCompose(compose, "", { env });
    expect(activeProfiles).toEqual(["qdrant", "collaboration"]);
  });

  it("drops an unresolvable token but keeps the resolvable ones", () => {
    const env = new Map<string, string>([
      ["COMPOSE_PROFILES", "${UNSET_NO_DEFAULT},postgresql,weaviate"],
    ]);
    const { activeProfiles } = parseCompose(compose, "", { env });
    expect(activeProfiles).toEqual(["postgresql", "weaviate"]);
  });
});
