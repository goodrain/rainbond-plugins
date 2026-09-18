# rainbond-copilot (rainagent) 后端服务镜像 —— 只构建并运行后端 HTTP 服务。
#
# 注意：刻意不写 `# syntax=docker/dockerfile:1`，否则 BuildKit 会先去 Docker Hub
# 拉 docker/dockerfile 前端镜像，在连不上 Docker Hub 的构建环境会直接超时失败。
#
# 背景：本仓库根目录同时有前端代码（index.html / src/ui / vite.config.ts）和后端
# 代码（src/server）。Rainbond 源码构建在没有 Dockerfile 时会把整个项目识别成前端
# 项目。提供本 Dockerfile 后，Rainbond 改走 Docker 构建，只编译并启动后端服务。
#
# 后端用 `tsc -p tsconfig.server.json` 编译到 dist-server/，再用 node 运行。
# 运行时这些文件按 process.cwd() 相对路径读取，必须随镜像一起放到工作目录下：
#   - src/knowledge/*.md    系统提示词知识库
#   - skills-src/rainbond/  skill 从 CDN 拉取失败时的最终 fallback
#   - migrations/           MySQL 存储模式下启动时执行的迁移脚本
#
# 依赖拉取（国内无代理也能构建）：
#   仓库的 package-lock.json 把 240+ 个 tarball 锁到了私有阿里云云效仓库
#   （packages.aliyun.com/<account>/...，无凭据访问返回 401），clean 构建环境
#   拿不到。因此这里【不使用 lockfile】，统一从公共镜像 npmmirror 重新解析依赖：
#   - 默认 registry = https://registry.npmmirror.com/ ，可用 --build-arg NPM_REGISTRY 覆盖
#   - 代价：放弃 lockfile 的精确版本锁定（按 package.json 的 semver 范围解析）
#   - 如确需代理：--build-arg HTTP_PROXY=... HTTPS_PROXY=... NO_PROXY=...
#
# base 镜像：
#   默认拉官方 node:20 / node:20-slim（Docker Hub），不走任何镜像代理。
#   可用 --build-arg NODE_IMAGE=... / NODE_SLIM_IMAGE=... 覆盖成你自己的 registry
#   （如 goodrain.me / 公司内网 registry / proxy.vvvv.ee 等镜像源）。

# base 镜像（在第一个 FROM 之前声明，供各阶段 FROM 引用）
ARG NODE_IMAGE=node:20
ARG NODE_SLIM_IMAGE=node:20-slim

# ---- builder: 安装全部依赖并编译后端 ----
FROM ${NODE_IMAGE} AS builder

ARG NPM_REGISTRY=https://registry.npmmirror.com/
ARG HTTP_PROXY=
ARG HTTPS_PROXY=
ARG NO_PROXY=
ENV HTTP_PROXY=${HTTP_PROXY} HTTPS_PROXY=${HTTPS_PROXY} NO_PROXY=${NO_PROXY} \
    http_proxy=${HTTP_PROXY} https_proxy=${HTTPS_PROXY} no_proxy=${NO_PROXY}

WORKDIR /app
# 故意不复制 package-lock.json：避免命中私有阿里云仓库的 resolved 地址
COPY package.json ./
RUN npm config set registry "$NPM_REGISTRY" \
    && npm install --no-audit --no-fund
COPY . .
# 清掉随源码带进来的私有 lockfile，确保后续不会被误用
RUN rm -f package-lock.json && npm run build:server

# ---- runtime: 仅生产依赖 + 编译产物 + 运行时资源 ----
FROM ${NODE_SLIM_IMAGE} AS runtime

ARG NPM_REGISTRY=https://registry.npmmirror.com/
ARG HTTP_PROXY=
ARG HTTPS_PROXY=
ARG NO_PROXY=

ENV NODE_ENV=production \
    COPILOT_API_HOST=0.0.0.0 \
    COPILOT_API_PORT=8787
WORKDIR /app

# git + ca-certificates 供源码画像工具（rainbond_get_project_source_profile）
# 浅克隆 manifest 用。node:20-slim 不含 git；**ca-certificates 必须显式列出**——
# 它只是 git 的 Recommends，会被 --no-install-recommends 跳过，缺了它 git 对
# ghfast.top 等 HTTPS 源握手会报 "unable to get local issuer certificate"（TLS 证书失败）。
# apt 源改用阿里云镜像（mirrors.aliyun.com），国内构建环境无需代理即可拉取，
# 避免默认 deb.debian.org 在隔离环境连不上导致 apt-get update 长时间卡死。
# 兼容 bookworm 的两种源文件格式：旧版 /etc/apt/sources.list 与新版 deb822
# /etc/apt/sources.list.d/debian.sources（缺失文件用 ; 忽略，不阻断 apt）。
# best-effort：apt 不可达时打印告警而不让整个镜像构建失败（功能优雅降级为 ok:false）。
# 如仍需代理：--build-arg HTTP_PROXY=... 或用 --build-arg NODE_SLIM_IMAGE=... 换基础镜像。
RUN sh -c 'sed -i "s|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g" /etc/apt/sources.list /etc/apt/sources.list.d/*.sources 2>/dev/null; apt-get update && apt-get install -y --no-install-recommends git ca-certificates && update-ca-certificates && rm -rf /var/lib/apt/lists/*' \
    || echo "WARNING: git/ca-certificates install failed — rainbond_get_project_source_profile will degrade to ok:false"

# 仅安装生产依赖（同样不用 lockfile，从公共镜像解析）
COPY package.json ./
RUN HTTP_PROXY="$HTTP_PROXY" HTTPS_PROXY="$HTTPS_PROXY" NO_PROXY="$NO_PROXY" \
    http_proxy="$HTTP_PROXY" https_proxy="$HTTPS_PROXY" no_proxy="$NO_PROXY" \
    sh -c 'npm config set registry "$0" && npm install --omit=dev --no-audit --no-fund && npm cache clean --force' "$NPM_REGISTRY"

# 编译后的后端
COPY --from=builder /app/dist-server ./dist-server

# 运行时按 cwd 读取的资源
COPY --from=builder /app/src/knowledge ./src/knowledge
COPY --from=builder /app/skills-src ./skills-src
COPY --from=builder /app/migrations ./migrations

EXPOSE 8787
CMD ["node", "dist-server/server/index.js"]
