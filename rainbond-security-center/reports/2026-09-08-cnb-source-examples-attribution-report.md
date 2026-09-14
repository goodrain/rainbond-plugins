# Rainbond CNB 与官方源码示例严重 / 高危问题归因报告

## 1. 审计目标

本报告只回答两个问题：

1. Rainbond 源码构建生成的最终镜像中，哪些严重/高危问题由 CNB builder、run image、lifecycle 或 Buildpack 引入。
2. Rainbond UI 和文档提供的官方源码示例中，哪些问题来自示例仓库本身，需要修改源码或依赖锁文件。

验收目标按本次要求设为：**最终运行镜像严重为 0、高危为 0，不接受仅隐藏 unfixed 漏洞作为通过。**

## 2. 数据与版本基线

### 2.1 线上环境

- 环境：`14.103.232.255:7070`
- 安全中心最近扫描：2026-09-08 10:38（Asia/Shanghai）
- 镜像覆盖：29 个镜像
- 镜像问题：严重 105 次命中、高危 1,631 次命中
- 本报告只使用与源码构建/CNB/官方示例有关的证据；KubeVirt、KubeBlocks、云应用商店模板和第三方镜像不归入 CNB 或示例源码责任。

### 2.2 Rainbond 代码基线

- `rainbond`：`b1cc75741 fix: exclude terminal pods from cluster resource allocation`
- `rainbond-ui`：`45670991 Merge pull request #1927 from goodrain/v6.9.9-pre`
- 默认 CNB builder：`registry.cn-hangzhou.aliyuncs.com/goodrain/ubuntu-noble-builder:0.0.98`
- 默认 CNB run image：`registry.cn-hangzhou.aliyuncs.com/goodrain/ubuntu-noble-run:0.0.73`
- PHP builder：`registry.cn-hangzhou.aliyuncs.com/goodrain/builder-jammy-full:0.3.613`
- PHP run image：`registry.cn-hangzhou.aliyuncs.com/goodrain/run-jammy-full:0.1.141`
- 纯静态项目固定 Buildpack：`paketo-buildpacks/nginx:1.0.12`

对应代码位置：

- `rainbond/builder/build/cnb/config.go`
- `rainbond/builder/build/cnb/lang_static.go`
- `rainbond/builder/build/cnb/job.go`
- `rainbond/db/mysql/mysql.go`
- `rainbond-ui/src/components/CodeCustomForm/sourceExamples.js`

### 2.3 官方示例仓库基线

- `https://gitee.com/rainbond/demo-2048.git`
  - 提交：`4a3b0abcbf9723b9f6a4d23b1e2b980638141580`
  - 时间：2019-11-12
- `https://gitee.com/rainbond/sourcecode-examples.git`
  - 提交：`b1e13c1d7e9eee7319d9623854c8ed207d7bfd51`
  - 时间：2026-05-18
- 扫描器：Trivy `0.71.1`，使用与环境安全插件一致的漏洞库逻辑。

## 3. 结论

| 分类 | 结论 | 是否需要改造 |
|---|---|---|
| 通用 CNB run image | `ubuntu-noble-run:0.0.73` 自身仍有 2 个 OpenSSL 高危 | 是 |
| CNB lifecycle | 当前 builder 中 launcher 使用 Go 1.26.1，命中 20 个高危 | 是 |
| 静态 Nginx Buildpack | `nginx:1.0.12` 的运行程序使用 Go 1.25.6，命中 1 严重 + 19 高危 | 是，已确认进入静态构建产物 |
| PHP run image | `run-jammy-full:0.1.141` 有 24 严重 + 335 高危 | 是，阻断 PHP CNB 发布 |
| 2048 官方示例源码 | 纯静态源码没有依赖清单；镜像中的 Go 漏洞不是示例业务代码引入 | 源码无严重/高危依赖问题；需做样例卫生改造 |
| Vite 官方示例 | 锁文件有 5 个高危 | 是 |
| Next.js 后端官方示例 | 锁文件有 20 个高危 | 是 |
| Go 官方示例 | 无第三方依赖，但 `go 1.26.1` 编译出的二进制有 20 个标准库高危 | 是 |
| Java 官方示例 | Spring Boot 4.0.3 已落后于包含安全修复的 4.0.8 | 是 |
| Flask / .NET / PHP 示例源码 | 当前未发现第三方严重/高危；最终镜像风险主要取决于 CNB 运行时 | 需要补可复现锁定和镜像门禁 |
| 隐藏/文档示例 | Django、NestJS、Gradle、Go multi-module 中有明确升级项 | 是 |

**总判断：两类问题同时存在。当前 2048 镜像的主要问题明确属于 CNB；官方示例仓库本身也存在必须修复的依赖和工具链版本问题。**

## 4. 第一类：CNB 引入的问题

### 4.1 2048 静态示例的证据链

线上组件信息：

- 应用/组件：`demo-2048`
- App ID：`833`
- Component ID：`grd82167`
- 创建方式：源码
- 仓库：`https://gitee.com/rainbond/demo-2048.git`
- 分支：`master`
- 提交：`4a3b0abc`
- Rainbond 识别语言：`static`
- 构建版本：`20260831184214`
- 扫描镜像：`zqh-demo-2048-demo-2048:20260831184214`
- 组件镜像风险：严重 1 / 高危 81 次资源命中

源码仓库只有 HTML、CSS、原生 JavaScript 和图片：

- 没有 `go.mod`
- 没有 `package.json` 或 lock 文件
- 没有 `Dockerfile`
- 没有任何 Go 二进制或 Go 依赖

Rainbond 对纯静态项目执行的代码路径为：

1. `lang_static.go` 返回 Nginx-only order。
2. 默认选择 `paketo-buildpacks/nginx:1.0.12`。
3. CNB creator 使用 `ubuntu-noble-run:0.0.73` 生成最终镜像。
4. CNB lifecycle launcher 和 Buildpack 的 launch 程序进入应用镜像。

因此，最终镜像出现 `stdlib v1.25.6`，不能归因到 2048 示例源码。

### 4.2 静态 Nginx Buildpack：已确认的 CNB 严重问题

直接扫描 `ubuntu-noble-builder:0.0.98`，与静态项目相关的结果：

| 目标 | Buildpack | Go 版本 | 严重 | 高危 |
|---|---|---:|---:|---:|
| `cnb/buildpacks/paketo-buildpacks_nginx/1.0.12/bin/configure` | Nginx 1.0.12 | 1.25.6 | 1 | 19 |
| `cnb/buildpacks/paketo-buildpacks_nginx/1.0.12/bin/run` | Nginx 1.0.12 | 1.25.6 | 1 | 19 |

线上 2048 镜像的严重漏洞详情同样显示：

- 漏洞：`CVE-2025-68121`
- 包：`stdlib`
- 安装版本：`v1.25.6`
- 修复版本：`1.25.7` 或 `1.24.13` 以上

版本完全一致，说明静态构建镜像中的严重问题来自 Nginx Buildpack 的 Go 程序。

上游最新版 `paketo-buildpacks/nginx:1.1.1` 已把 Go 升到 1.26.5：

- 严重降为 0
- 仍有 8 个高危

因此只把 `1.0.12` 改为 `1.1.1` 仍不满足“严重/高危为 0”。需要采用以下方案之一：

1. 等待上游发布使用 Go 1.26.6+ 的 Nginx Buildpack。
2. Rainbond 基于 `v1.1.1` 重新打包，使用 Go 1.26.8 或 Go 1.27.1 编译 `configure`、`run`，发布 Rainbond 固定版本并写入 builder。

建议优先方案 2，以免安全门禁受上游发版节奏影响。

### 4.3 CNB lifecycle：所有源码构建都会受影响

当前 builder 中：

- `cnb/lifecycle/launcher`：Go 1.26.1，20 个高危
- `cnb/lifecycle/lifecycle`：Go 1.26.1，20 个高危
- Goodrain builder 源配置仍固定 lifecycle `0.21.6`

`launcher` 是最终 CNB 应用镜像的启动入口，因此这不是仅存在于 builder 的“构建时噪声”，会影响所有使用该 lifecycle 生成的应用镜像。

上游当前 lifecycle 为 `0.21.18`，源码 `go.mod` 已使用 Go `1.26.6`。根据本次 Trivy 修复版本集合，Go 1.26.6 已覆盖当前 launcher 的全部标准库高危修复。

整改：

- Goodrain builder 的 `builders/builder/builder.toml` 和 buildpackless 配置升级到 lifecycle `0.21.18` 或更高。
- 重新发布 `ubuntu-noble-builder`，不得只修改 Rainbond 中的镜像 tag 常量。
- 使用新 builder 构建每种语言的示例镜像并复扫 launcher。

### 4.4 通用 Noble run image：所有非 PHP CNB 镜像的基础层

直接扫描 `ubuntu-noble-run:0.0.73`：

| 软件包 | 安装版本 | 修复版本 | 严重 | 高危 |
|---|---|---|---:|---:|
| `libssl3t64` | `3.0.13-0ubuntu3.7` | `3.0.13-0ubuntu3.11` | 0 | 1 |
| `openssl` | `3.0.13-0ubuntu3.7` | `3.0.13-0ubuntu3.11` | 0 | 1 |

整改：

- 重新构建 run image，并在构建当天执行完整的 Ubuntu 安全更新。
- 固定新镜像 digest，不使用漂移的 `latest` 作为 Rainbond 发布基线。
- 在 builder 发布前同时扫描 build image、run image 和实际生成的应用镜像。

### 4.5 PHP Jammy run image：当前最严重的 CNB 阻断项

直接扫描 `run-jammy-full:0.1.141`：

| 软件包 | 安装版本 | 严重 | 高危 | 处理方式 |
|---|---|---:|---:|---|
| `linux-libc-dev` | `5.15.0-173.183` | 24 | 329 | 从运行镜像移除；这是开发头文件包，不应位于最终 runtime |
| `libssl3` | `3.0.2-0ubuntu1.21` | 0 | 1 | 升级至 `3.0.2-0ubuntu1.25` 或更高 |
| `openssl` | `3.0.2-0ubuntu1.21` | 0 | 1 | 升级至 `3.0.2-0ubuntu1.25` 或更高 |
| `rsync` | `3.2.7-0ubuntu0.22.04.4` | 0 | 2 | 升级至 `3.2.7-0ubuntu0.22.04.6` 或移除 |
| `ubuntu-advantage-tools` / `ubuntu-pro-client` | `37.1ubuntu0~22.04` | 0 | 2 | 升级至 `37.2ubuntu~22.04.1` 或从 runtime 移除 |

当前 PHP CNB 无法满足发布门禁。应先完成 run image 最小化和安全升级，再允许 PHP 示例进入最终验收。

### 4.6 builder 内 Buildpack 的系统性风险

`ubuntu-noble-builder:0.0.98` 中大量 Buildpack 二进制使用 Go 1.24.6、1.25.5、1.25.6、1.26.0、1.26.1 编译，包括：

- Goodrain `pnpm-install`、`pnpm-start`
- Paketo `npm-install`、`npm-start`、`node-start`、`yarn-start`
- `cpython`、`pip`、`python-start`
- `go-build`、`go-mod-vendor`、`go-dist`
- `procfile`、`ca-certificates`、`environment-variables`
- Java、.NET、Nginx 相关 Buildpack

扫描 builder 会包含构建阶段二进制，不能把所有命中都算进最终应用镜像。但它证明当前 builder 缺少统一的“Buildpack 编译工具链安全基线”。必须通过实际语言样例构建来判定哪些 launch layer 进入最终镜像。

## 5. 第二类：Rainbond 官方源码示例自身问题

### 5.1 UI 对用户可见的 8 个示例

真实清单来自 `rainbond-ui/src/components/CodeCustomForm/sourceExamples.js`。

| UI 示例 | 仓库/子目录 | 源码问题结论 | 必须修改 |
|---|---|---|---|
| 2048 Demo | `demo-2048.git` | 无第三方依赖严重/高危；镜像漏洞来自 CNB | 清理失效 Procfile/旧文件，迁移到统一示例仓库；CNB 修复后重建 |
| Java Demo | `java/springboot-maven` | Spring Boot 4.0.3 已缺少多个后续安全修复 | 升级到 Spring Boot 4.0.8，重新解析依赖并扫描 |
| Vite Demo | `nodejs/vite` | 0 严重 / 5 高危 | 更新 Vite 及锁文件中的 nanoid、postcss |
| Node.js Demo | `nodejs/nextjs-backend` | 0 严重 / 20 高危 | Next.js 升级到 16.3.4；同步更新 React、sharp、postcss、nanoid、browserslist |
| Golang Demo | `go/single-module` | 无第三方依赖；Go 1.26.1 编译产物有 20 高危 | 升级 `go` 指令与平台允许版本到 1.26.8 或 1.27.1 |
| Python Demo | `python/flask` | Flask 3.1.3 当前未发现严重/高危 | 增加可复现 lock/hash，扫描完整传递依赖 |
| .NET Demo | `dotnet` | 无第三方 PackageReference 严重/高危 | 由 CNB .NET runtime 镜像门禁保证；建议增加 lock 文件 |
| PHP Demo | `php` | Composer lock 无第三方包问题 | 源码可保留；当前 PHP run image 严重不合格，必须先修 CNB |

### 5.2 示例仓库锁文件扫描结果

`sourcecode-examples` 全仓离线锁文件扫描合计：**15 个严重、269 个高危命中**。

| 示例目录 | 严重 | 高危 | 主要问题包 |
|---|---:|---:|---|
| `nodejs/angular` | 1 | 18 | Angular 19.2.18、path-to-regexp |
| `nodejs/create-react-app` | 2 | 56 | shell-quote、websocket-driver、postcss、node-forge 等 |
| `nodejs/docusaurus` | 2 | 36 | shell-quote、websocket-driver、js-yaml、image-size 等 |
| `nodejs/koa` | 0 | 2 | koa、path-to-regexp |
| `nodejs/nestjs-npm` | 0 | 5 | multer 2.0.2、path-to-regexp 8.3.0 |
| `nodejs/nestjs-pnpm` | 0 | 5 | multer 2.0.2、path-to-regexp 8.3.0 |
| `nodejs/nextjs-backend` | 0 | 20 | Next 16.1.6、sharp、postcss、nanoid、browserslist |
| `nodejs/nextjs-frontend` | 0 | 18 | Next、sharp、postcss、nanoid |
| `nodejs/nuxt-backend` | 5 | 51 | Nuxt、seroval、simple-git、tar、Vite 等 |
| `nodejs/nuxt-frontend` | 5 | 51 | Nuxt、seroval、simple-git、tar、Vite 等 |
| `nodejs/vite` | 0 | 5 | nanoid、postcss |
| `python/django` | 0 | 2 | Django 5.2.12 |

### 5.3 可见 Vite Demo 的精确修改

当前锁文件：

- `nanoid 3.3.11`：3 个高危
- `postcss 8.5.6`：2 个高危

最低修复目标：

- `nanoid >= 3.3.18`（或安全的当前主版本）
- `postcss >= 8.5.18`
- `vite >= 7.3.5`；建议验证后升级到当前 `8.2.2`

需要修改：

- `nodejs/vite/package.json`
- `nodejs/vite/pnpm-lock.yaml`

在临时副本中升级至当前依赖后，Trivy 复扫结果为 **0 严重 / 0 高危**。本机 pnpm 11 的 build-script 审批策略阻止了 esbuild 安装脚本，因此 Vite 构建仍需在项目 CI 的受控 pnpm 配置下验证，不能仅凭锁文件复扫判定发布通过。

### 5.4 可见 Node.js / Next.js Demo 的精确修改

当前 `nextjs-backend`：

| 包 | 当前版本 | 漏洞 | 建议版本 |
|---|---:|---:|---:|
| `next` | 16.1.6 | 12 高危 | 16.3.4（最低应覆盖 16.2.11 的全部修复） |
| `sharp` | 0.34.5 | 1 高危 | 0.35.0+ |
| `postcss` | 8.4.31 | 2 高危 | 8.5.18+ |
| `nanoid` | 3.3.11 | 3 高危 | 3.3.18+ |
| `browserslist` | 4.28.1 | 2 高危 | 4.28.7+ |

需要修改：

- `nodejs/nextjs-backend/package.json`
- `nodejs/nextjs-backend/pnpm-lock.yaml`

临时验证结果：

- Next 16.3.4、React 19.2.8 及最新安全传递依赖
- Trivy：0 严重 / 0 高危
- `next build --webpack`：通过
- 仍有 `next.config.js` 被当作 ES Module 重解析的警告；应给 `package.json` 增加 `"type": "module"`，或把配置改成 `.mjs`/CommonJS 对应格式。

### 5.5 Golang Demo 的精确修改

两个 Go 示例均固定：

```text
go 1.26.1
```

实测：

- 用 Go 1.26.1 编译 `go/single-module/cmd/web`，二进制扫描得到 20 个高危标准库漏洞。
- 用 Go 1.26.8 编译同一源码，扫描结果为 0 严重 / 0 高危。

同时，Rainbond 的 CNB 版本种子和 allowlist 目前只有 Go `1.24`、`1.25`，但示例声明 `1.26.1`。在严格版本策略开启时，源码会被归一化为 `1.26` 并被策略拒绝；即使未拒绝，当前 builder 也未形成经过验证的 Go 1.26 安全基线。

必须成组修改：

- `sourcecode-examples/go/single-module/go.mod`
- `sourcecode-examples/go/multi-module/go.mod`
- `rainbond/db/mysql/mysql.go` 的 CNB Go 版本种子
- `rainbond/builder/build/cnb/version_policy.go` 的默认版本
- Goodrain builder 中 `go-dist` 及相关 Buildpack

建议基线：Go `1.26.8` 或 Go `1.27.1`，并使用完整 patch 版本做构建验收。

### 5.6 Java Demo 的精确修改

Maven 与 Gradle 示例当前均为 Spring Boot `4.0.3`。Spring Boot 官方后续版本已修复多项高危问题：

- 4.0.4 修复 Actuator 路径认证绕过。
- 4.0.6 修复 TLS 主机名校验、DevTools secret 比较、临时目录和授权规则等问题。
- 4.0.7 继续修复 SSL 主机名校验和可预测临时目录问题。
- 当前 4.0.x 维护版本为 4.0.8。

必须修改：

- `java/springboot-maven/pom.xml`：父版本升级到 `4.0.8`
- `java/springboot-gradle/build.gradle`：插件版本升级到 `4.0.8`
- 重新生成/解析完整依赖树并产生 SBOM

本次 Maven Central 对当前出口返回 429，导致 Trivy 无法在线展开 Maven 传递依赖；因此 Java 当前状态不能标记为“已验证为 0”。CI 必须缓存 Maven 依赖并扫描实际 JAR/最终镜像。

### 5.7 隐藏示例的明确修改

- `python/django/requirements.txt`
  - `Django 5.2.12` 有 2 个高危。
  - 升级到 `5.2.13+`；若允许升级大版本，可评估当前 6.1.x。
- `nodejs/nestjs-npm` / `nodejs/nestjs-pnpm`
  - `multer 2.0.2` 有 4 个高危，升级到至少 `2.2.0`。
  - `path-to-regexp 8.3.0` 有 1 个高危，升级到 `8.4.0+`。
- `java/springboot-gradle`
  - 同 Maven 示例升级 Spring Boot 4.0.8。
- `go/multi-module`
  - 同单模块示例升级到 Go 1.26.8/1.27.1。

### 5.8 2048 示例源码的非漏洞改造

`demo-2048` 没有严重/高危依赖漏洞，但作为 Rainbond 默认入口示例仍有维护问题：

- 仓库最后提交停留在 2019 年。
- `Procfile` 内容为 `web: sh boot.sh`，但仓库不存在 `boot.sh`。
- 保留与 Rainbond 静态 CNB 无关的旧 `Rakefile`。
- HTML 中多个 `target="_blank"` 外链没有 `rel="noopener noreferrer"`。
- 示例分散在独立仓库，不利于统一安全门禁。

建议把 2048 示例迁入 `sourcecode-examples/static/2048`，删除失效 Procfile/Rakefile，修正外链属性，并由同一 CI 生成安全报告。

## 6. 责任边界

### 6.1 归 CNB/Rainbond 构建体系

- run image 中的 Ubuntu 软件包漏洞
- `/cnb/lifecycle/launcher` 和 lifecycle 二进制漏洞
- Buildpack 提供并进入 launch layer 的 Nginx、启动助手、证书助手等二进制漏洞
- Rainbond 固定的 builder/run image/Buildpack 版本过旧
- Rainbond 允许的语言版本无法选择安全 patch 版本

### 6.2 归官方示例源码

- `package.json`、lock 文件、`requirements.txt`、`pom.xml`、`build.gradle`、`go.mod` 中固定的易受攻击版本
- 示例自身错误或失效的启动配置
- 缺少 lock/SBOM 导致无法复现和无法证明为 0

### 6.3 不归入这两类

- KubeVirt、KubeBlocks 等第三方 Kubernetes 工作负载
- 云应用商店或本地应用市场模板生成的镜像
- 用户自己的源码依赖
- Dockerfile 自定义基础镜像（由对应 Dockerfile/镜像维护者负责）

## 7. 必须增加的发布门禁

建议在 Goodrain builder 和 `sourcecode-examples` CI 中建立以下矩阵：

1. 使用即将发布的真实 Rainbond builder/run image。
2. 构建 UI 可见的全部 8 个示例：static、Java、Vite、Next.js、Go、Flask、.NET、PHP。
3. 同时覆盖 amd64、arm64。
4. 对以下对象分别执行 Trivy：
   - builder image
   - run image
   - Buildpack OCI 包
   - 最终应用镜像
5. 使用 `--severity CRITICAL,HIGH --exit-code 1`，任一严重或高危直接阻断发布。
6. 检查每个漏洞的 target/path，区分 build-only 与 launch layer；最终应用镜像必须为 0。
7. 保存 CycloneDX/SPDX SBOM，并记录 builder、run image、Buildpack、lifecycle 的不可变 digest。
8. 安全中心报告必须验证扫描镜像 digest 与实际运行容器 `imageID` 一致后，才能作为验收证据。

## 8. 扫描数据一致性问题

当前 2048 组件详情中出现以下冲突：

- 扫描镜像：`zqh-demo-2048-demo-2048:20260831184214`
- 页面显示的“实际运行镜像”：`goodrain.me/zq-claude-test-gr6b0838:20260827174722`

两者引用明显不同。安全中心同时仍能看到旧 ReplicaSet/StatefulSet 使用的历史镜像，例如：

- `zqh-demo-2048-grdf92ae:20260814152602`
- `zqh-demo-2048-gr8a8482:20260818155942`

这说明平台级统计中混有历史资源，且当前组件存在扫描镜像与运行镜像不一致。CNB 构建产物本身的漏洞归因仍然成立，但在“当前线上是否已修复”的验收阶段必须按 digest 重新核对，不能仅看镜像名称或旧 VulnerabilityReport。

## 9. 推荐实施顺序

1. 重做 PHP run image：移除 `linux-libc-dev`，清除 24 严重/329 高危主因。
2. 重建通用 Noble run image，升级 OpenSSL。
3. builder 升级 lifecycle 至 0.21.18+。
4. 重打 Nginx Buildpack，使用 Go 1.26.8/1.27.1，不能只升级到仍有 8 高危的 1.1.1 原包。
5. 全量刷新会进入 launch layer 的 Buildpack 二进制。
6. 修复 8 个可见示例：优先 Next.js、Vite、Go、Java。
7. 修复隐藏/文档示例及仓库内未暴露示例。
8. 建立双架构 CNB 示例构建与最终镜像零严重/高危门禁。
9. 用新 builder 重新构建 2048 等示例并复扫；确认镜像 digest 与实际运行 `imageID` 一致。

## 10. 参考资料

- [Rainbond：使用源代码部署](https://www.rainbond.com/docs/how-to-guides/app-deploy/source-code)
- [Rainbond：静态 HTML 使用 Paketo Nginx Buildpack](https://www.rainbond.com/docs/how-to-guides/app-deploy/source-code/html)
- [Paketo Nginx Buildpack](https://github.com/paketo-buildpacks/nginx)
- [Paketo Nginx Buildpack Releases](https://github.com/paketo-buildpacks/nginx/releases)
- [Cloud Native Buildpacks lifecycle Releases](https://github.com/buildpacks/lifecycle/releases)
- [Goodrain ubuntu-noble-builder](https://github.com/goodrain/ubuntu-noble-builder)
- [Spring Boot Releases](https://spring.io/blog/category/releases)
- [Go Release History and Support Policy](https://go.dev/doc/devel/release)
- [Trivy vulnerability severity and vendor data selection](https://trivy.dev/docs/latest/guide/scanner/vulnerability/)

---

报告生成时间：2026-09-08（Asia/Shanghai）。本报告为只读审计结果，未触发线上构建、扫描或配置修改。
