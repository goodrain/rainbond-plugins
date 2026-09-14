# Rainbond 安全中心严重 / 高危问题整改报告

## 1. 报告范围

- 环境：`14.103.232.255:7070`
- 数据来源：Rainbond 安全中心平台级报告（Trivy Operator 扫描结果）
- 最近扫描时间：2026-09-07 17:03（Asia/Shanghai）
- 本报告范围：全部严重、高危镜像问题，并补充全部高危运行安全问题
- 说明：扫描器按“漏洞编号 × 软件包”聚合展示；同一漏洞可能命中多个镜像、组件或软件包，因此“问题记录数”“漏洞编号数”“命中次数”不是同一个统计口径。

## 2. 执行摘要

| 范围 | 严重 | 高危 | 去重后的问题记录 | 去重后的漏洞/检查项 |
|---|---:|---:|---:|---:|
| 镜像安全 | 105 次命中 | 1,632 次命中 | 45 条严重 + 479 条高危 | 29 个严重编号 + 264 个高危编号 |
| 运行安全 | 0 | 94 次命中 | 7 类高危配置/权限问题 | 7 个检查项 |
| 环境合计 | 105 | 1,726 | - | - |

镜像扫描覆盖 29 个镜像，风险涉及 5 个团队。按团队统计如下：

| 优先级 | 团队 | 严重 | 高危 | 覆盖范围 |
|---:|---|---:|---:|---|
| 1 | 平台插件 | 59 | 929 | 21 个镜像 / 32 个资源 |
| 2 | zqh | 15 | 323 | 4 个镜像 / 24 个资源 |
| 3 | admin 工作空间 | 20 | 279 | 1 个镜像 / 10 个资源 |
| 4 | e2e-bot | 8 | 152 | 4 个镜像 / 4 个资源 |
| 5 | zq | 3 | 43 | 1 个镜像 / 13 个资源 |

## 3. 结论与整改顺序

1. **不要逐个在旧镜像里打补丁作为主方案。** 报告中大量包版本带有 `deb9u*`，说明至少部分镜像基于 Debian 9 Stretch。Debian 9 的官方 LTS 已于 2022 年 6 月结束，继续使用会持续累积无官方补丁的问题。优先把这类镜像迁移到仍受支持的 Debian 13/12、当前 Alpine 或对应厂商受支持的基础镜像，再重新构建。
2. **优先升级 Go 工具链并全量重编译 Go 二进制。** `stdlib` 一项涉及 30 个严重/高危编号、396 个资源命中；`golang.org/x/crypto`、`x/net`、gRPC 等也有大量命中。仅替换运行时基础镜像不能修复静态链接进二进制的 Go 标准库和模块。
3. **随后集中处理 TLS / SSH / 网络库。** OpenSSL、GnuTLS、curl、OpenSSH、gRPC、Go crypto/net 直接位于远程输入和认证边界，优先级高于只在本地工具链中可触发的问题。
4. **对“暂无修复版本”不要长期等待。** 优先升级发行版/基础镜像或删除无用包；确实无法升级时，限制外部输入、网络暴露和文件处理能力，并设置临时例外的到期时间。
5. **最后修运行时基线。** 94 次高危运行命中中，最大项是只读根文件系统未启用（28 个资源）和默认安全上下文（22 个资源）。先处理 `privileged`、`hostNetwork`、`hostPID`、`hostPath` 与高权限 RBAC，再推广只读根文件系统和显式安全上下文。

建议分批发布：先在非生产环境重建镜像并运行回归测试，再灰度替换；每批发布后重新触发安全扫描，以“严重为 0，高危显著下降且无新增”为验收条件。

## 4. 高危运行安全问题（全部 7 类）

| 检查项 | 影响资源 | 中文原因 | 修改建议 |
|---|---:|---|---|
| AVD-KSV-0009 | 1 | 工作负载开启 `hostNetwork` 后与宿主机共享网络命名空间，会绕过部分容器网络隔离并扩大横向移动范围。 | 删除或设置 `spec.template.spec.hostNetwork: false`；若确为网络组件所需，单独隔离命名空间、节点和服务账号。 |
| AVD-KSV-0010 | 1 | 开启 `hostPID` 后容器可以看到宿主机进程，增加进程信息泄露、调试附加和提权风险。 | 删除或设置 `spec.template.spec.hostPID: false`；仅对受控的节点诊断组件做有时限例外。 |
| AVD-KSV-0014 | 28 | 根文件系统可写，攻击者进入容器后可落盘工具、篡改程序或建立持久化。 | 设置 `containers[].securityContext.readOnlyRootFilesystem: true`；需要写入的目录改挂 `emptyDir` 或持久卷，并逐项限定挂载路径。 |
| AVD-KSV-0017 | 2 | `privileged: true` 赋予容器接近宿主机 root 的能力，容器逃逸后果严重。 | 设置 `containers[].securityContext.privileged: false`，删除不必要 capabilities，默认 `drop: ["ALL"]`，再按需最小化添加。 |
| AVD-KSV-0056 | 1 | 服务账号可修改 Kubernetes 网络资源，权限超过只读需要，令牌泄露后可改变流量路径或隔离策略。 | 将网络资源权限收敛为 `get/list/watch`；写权限拆分给专用控制器服务账号，并限制命名空间范围。 |
| AVD-KSV-0118 | 22 | 依赖默认安全上下文会让运行用户、提权、capabilities、Seccomp 等关键控制处于不确定或宽松状态。 | 显式配置 `runAsNonRoot: true`、固定非 0 UID/GID、`allowPrivilegeEscalation: false`、`capabilities.drop: ["ALL"]`、`seccompProfile.type: RuntimeDefault`，并按应用需要补充例外。 |
| AVD-KSV-0121 | 2 | 使用被禁止的 `hostPath` 会把宿主机敏感目录暴露给容器，可能造成凭据、运行时套接字或系统文件泄露/篡改。 | 删除对应 `hostPath`；改用 ConfigMap、Secret、PVC 或 CSI。不可避免时只读挂载精确文件路径，并限制到专用节点。 |

## 5. 严重镜像问题（全部 29 个漏洞编号）

下表的“资源命中”是同一漏洞在各软件包问题行上的受影响资源数之和，可能因同一资源同时包含多个相关包而重复计数。

| 漏洞编号 | 类别 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---|---:|---|---|
| [CVE-2017-12424](https://nvd.nist.gov/vuln/detail/CVE-2017-12424) | 内存安全 | login, passwd | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 login 到修复版本 1:4.4-4.1+deb9u1<br>升级 passwd 到修复版本 1:4.4-4.1+deb9u1 |
| [CVE-2017-14062](https://nvd.nist.gov/vuln/detail/CVE-2017-14062) | 内存安全 | libidn11 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libidn11 到修复版本 1.33-1+deb9u1 |
| [CVE-2019-12900](https://nvd.nist.gov/vuln/detail/CVE-2019-12900) | 完整性/供应链校验 | libbz2-1.0 | 1 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 关注 libbz2-1.0 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2019-8457](https://nvd.nist.gov/vuln/detail/CVE-2019-8457) | 内存安全 | libdb5.3, libsqlite3-0 | 2 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 关注 libdb5.3 并等待上游修复版本<br>关注 libsqlite3-0 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2021-3520](https://nvd.nist.gov/vuln/detail/CVE-2021-3520) | 内存安全 | liblz4-1 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 liblz4-1 到修复版本 0.0~r131-2+deb9u1 |
| [CVE-2021-36159](https://nvd.nist.gov/vuln/detail/CVE-2021-36159) | 内存安全 | apk-tools | 1 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 apk-tools 到修复版本 2.10.7-r0 |
| [CVE-2021-3711](https://nvd.nist.gov/vuln/detail/CVE-2021-3711) | 内存安全 | libcrypto1.1, libssl1.1 | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libcrypto1.1 到修复版本 1.1.1l-r0<br>升级 libssl1.1 到修复版本 1.1.1l-r0 |
| [CVE-2022-1664](https://nvd.nist.gov/vuln/detail/CVE-2022-1664) | 输入校验与其他 | dpkg | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 dpkg 到修复版本 1.18.26 |
| [CVE-2022-29155](https://nvd.nist.gov/vuln/detail/CVE-2022-29155) | 注入攻击 | libldap-2.4-2, libldap-common | 2 | SQL 输入未被正确参数化或校验，攻击者可能读取、修改数据库内容或绕过业务限制。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u9<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u9 |
| [CVE-2022-37434](https://nvd.nist.gov/vuln/detail/CVE-2022-37434) | 内存安全 | zlib | 1 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 zlib 到修复版本 1.2.11-r4 |
| [CVE-2023-45853](https://nvd.nist.gov/vuln/detail/CVE-2023-45853) | 内存安全 | zlib1g | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 zlib1g 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2023-49569](https://nvd.nist.gov/vuln/detail/CVE-2023-49569) | 命令注入/代码执行 | github.com/go-git/go-git/v5 | 1 | 外部参数未被安全处理，可能造成命令/参数注入，严重时可执行任意代码。 | 升级 github.com/go-git/go-git/v5 到修复版本 5.11.0 |
| [CVE-2024-24790](https://nvd.nist.gov/vuln/detail/CVE-2024-24790) | 输入校验与其他 | stdlib | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 stdlib 到修复版本 1.21.11, 1.22.4 |
| [CVE-2024-8986](https://nvd.nist.gov/vuln/detail/CVE-2024-8986) | 信息泄露 | github.com/grafana/grafana-plugin-sdk-go | 1 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 github.com/grafana/grafana-plugin-sdk-go 到修复版本 0.250.0 |
| [CVE-2025-21613](https://nvd.nist.gov/vuln/detail/CVE-2025-21613) | 命令注入/代码执行 | github.com/go-git/go-git/v5 | 1 | 外部参数未被安全处理，可能造成命令/参数注入，严重时可执行任意代码。 | 升级 github.com/go-git/go-git/v5 到修复版本 5.13.0 |
| [CVE-2025-58050](https://nvd.nist.gov/vuln/detail/CVE-2025-58050) | 内存安全 | pcre2 | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 pcre2 到修复版本 10.46-r0 |
| [CVE-2025-68121](https://nvd.nist.gov/vuln/detail/CVE-2025-68121) | 密码/TLS | stdlib | 12 | TLS/证书校验或密码协议处理存在缺陷，可能导致错误信任、认证绕过、崩溃或敏感数据风险。 | 升级 stdlib 到修复版本 1.24.13, 1.25.7, 1.26.0-rc.3 |
| [CVE-2026-13221](https://nvd.nist.gov/vuln/detail/CVE-2026-13221) | 拒绝服务 | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 正则表达式处理边界不当，特制输入可能造成内存破坏或资源耗尽。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-31789](https://nvd.nist.gov/vuln/detail/CVE-2026-31789) | 内存安全 | libcrypto3, libssl3 | 13 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libcrypto3 到修复版本 3.5.6-r0<br>升级 libssl3 到修复版本 3.5.6-r0 |
| [CVE-2026-33186](https://nvd.nist.gov/vuln/detail/CVE-2026-33186) | 认证/授权绕过 | google.golang.org/grpc | 6 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 google.golang.org/grpc 到修复版本 1.79.3 |
| [CVE-2026-33845](https://nvd.nist.gov/vuln/detail/CVE-2026-33845) | 密码/TLS | libgnutls30, gnutls | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libgnutls30 到修复版本 3.7.9-2+deb12u7<br>升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42010](https://nvd.nist.gov/vuln/detail/CVE-2026-42010) | 认证/授权绕过 | libgnutls30, gnutls | 2 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 libgnutls30 到修复版本 3.7.9-2+deb12u7<br>升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42496](https://nvd.nist.gov/vuln/detail/CVE-2026-42496) | 路径穿越/任意文件访问 | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-56123](https://nvd.nist.gov/vuln/detail/CVE-2026-56123) | 内存安全 | socat | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 socat 到修复版本 1.8.1.2-r0 |
| [CVE-2026-56854](https://nvd.nist.gov/vuln/detail/CVE-2026-56854) | 认证/授权绕过 | golang.org/x/crypto | 8 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 golang.org/x/crypto 到修复版本 0.55.0 |
| [CVE-2026-59873](https://nvd.nist.gov/vuln/detail/CVE-2026-59873) | 拒绝服务 | tar | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 tar 到修复版本 7.5.19 |
| [CVE-2026-60002](https://nvd.nist.gov/vuln/detail/CVE-2026-60002) | 内存安全 | openssh-client-common, openssh-client-default, openssh-keygen | 3 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 openssh-client-common 到修复版本 10.3_p1-r1<br>升级 openssh-client-default 到修复版本 10.3_p1-r1<br>升级 openssh-keygen 到修复版本 10.3_p1-r1 |
| [CVE-2026-8376](https://nvd.nist.gov/vuln/detail/CVE-2026-8376) | 内存安全 | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [GHSA-r277-6w6q-xmqw](https://github.com/advisories/GHSA-r277-6w6q-xmqw) | 认证/授权绕过 | github.com/getkin/kin-openapi | 1 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 github.com/getkin/kin-openapi 到修复版本 0.144.0 |

## 6. 高危镜像问题（全部 264 个漏洞编号）

为便于整改，高危项按中文成因分类。每条均保留扫描器给出的修复版本建议；“暂无修复版本”的条目应通过升级基础镜像、移除无用包或缩小暴露面处理。

| 中文成因分类 | 漏洞编号数 | 资源命中（可重复） |
|---|---:|---:|
| 认证/授权绕过 | 3 | 11 |
| 权限提升 | 4 | 37 |
| 命令注入/代码执行 | 3 | 15 |
| 路径穿越/任意文件访问 | 10 | 32 |
| 内存安全 | 58 | 177 |
| 密码/TLS | 41 | 265 |
| 信息泄露 | 6 | 13 |
| 拒绝服务 | 48 | 287 |
| 完整性/供应链校验 | 4 | 10 |
| 输入校验与其他 | 87 | 288 |

### 6.1 认证/授权绕过（3 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2024-45337](https://nvd.nist.gov/vuln/detail/CVE-2024-45337) | golang.org/x/crypto | 2 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 golang.org/x/crypto 到修复版本 0.31.0 |
| [CVE-2026-1965](https://nvd.nist.gov/vuln/detail/CVE-2026-1965) | curl, libcurl | 2 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 curl 到修复版本 7.76.1-40.el9_8.5<br>升级 libcurl 到修复版本 7.76.1-40.el9_8.5 |
| [CVE-2026-46595](https://nvd.nist.gov/vuln/detail/CVE-2026-46595) | golang.org/x/crypto | 7 | 认证或授权校验不完整，攻击者可能绕过访问控制，取得未授权访问。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |

### 6.2 权限提升（4 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2026-16742](https://nvd.nist.gov/vuln/detail/CVE-2026-16742) | libsystemd0, libudev1 | 2 | 权限边界处理不当，低权限主体可能提升权限或扩大可操作范围。 | 关注 libsystemd0 并等待上游修复版本<br>关注 libudev1 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-39821](https://nvd.nist.gov/vuln/detail/CVE-2026-39821) | golang.org/x/net, stdlib | 31 | 权限边界处理不当，低权限主体可能提升权限或扩大可操作范围。 | 升级 golang.org/x/net 到修复版本 0.55.0<br>升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-4878](https://nvd.nist.gov/vuln/detail/CVE-2026-4878) | libcap2, libcap | 2 | 权限边界处理不当，低权限主体可能提升权限或扩大可操作范围。 | 升级 libcap2 到修复版本 1:2.66-4+deb12u3<br>升级 libcap 到修复版本 2.48-10.el9_8.1 |
| [CVE-2026-54369](https://nvd.nist.gov/vuln/detail/CVE-2026-54369) | libacl1, libacl | 2 | 权限边界处理不当，低权限主体可能提升权限或扩大可操作范围。 | 关注 libacl1 并等待上游修复版本<br>升级 libacl 到修复版本 2.4.0-1.el9_8<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |

### 6.3 命令注入/代码执行（3 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2022-1292](https://nvd.nist.gov/vuln/detail/CVE-2022-1292) | libssl1.1, openssl | 2 | 外部参数未被安全处理，可能造成命令/参数注入，严重时可执行任意代码。 | 升级 libssl1.1 到修复版本 1.1.0l-1~deb9u6<br>升级 openssl 到修复版本 1.1.0l-1~deb9u6 |
| [CVE-2025-15467](https://nvd.nist.gov/vuln/detail/CVE-2025-15467) | libcrypto3, libssl3 | 12 | 外部参数未被安全处理，可能造成命令/参数注入，严重时可执行任意代码。 | 升级 libcrypto3 到修复版本 3.5.5-r0<br>升级 libssl3 到修复版本 3.5.5-r0 |
| [CVE-2025-64756](https://nvd.nist.gov/vuln/detail/CVE-2025-64756) | glob | 1 | 外部参数未被安全处理，可能造成命令/参数注入，严重时可执行任意代码。 | 升级 glob 到修复版本 11.1.0, 10.5.0 |

### 6.4 路径穿越/任意文件访问（10 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2026-23745](https://nvd.nist.gov/vuln/detail/CVE-2026-23745) | tar | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 tar 到修复版本 7.5.3 |
| [CVE-2026-23950](https://nvd.nist.gov/vuln/detail/CVE-2026-23950) | tar | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 tar 到修复版本 7.5.4 |
| [CVE-2026-24842](https://nvd.nist.gov/vuln/detail/CVE-2026-24842) | tar | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 tar 到修复版本 7.5.7 |
| [CVE-2026-26960](https://nvd.nist.gov/vuln/detail/CVE-2026-26960) | tar | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 tar 到修复版本 7.5.8 |
| [CVE-2026-29786](https://nvd.nist.gov/vuln/detail/CVE-2026-29786) | tar | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 tar 到修复版本 7.5.10 |
| [CVE-2026-39822](https://nvd.nist.gov/vuln/detail/CVE-2026-39822) | stdlib | 19 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 stdlib 到修复版本 1.25.12, 1.26.5, 1.27.0-rc.2 |
| [CVE-2026-42497](https://nvd.nist.gov/vuln/detail/CVE-2026-42497) | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-44973](https://nvd.nist.gov/vuln/detail/CVE-2026-44973) | github.com/go-git/go-billy/v5 | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 github.com/go-git/go-billy/v5 到修复版本 5.9.0 |
| [CVE-2026-50163](https://nvd.nist.gov/vuln/detail/CVE-2026-50163) | oras.land/oras-go/v2 | 1 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 oras.land/oras-go/v2 到修复版本 2.6.2 |
| [CVE-2026-71556](https://nvd.nist.gov/vuln/detail/CVE-2026-71556) | github.com/go-git/go-git/v5 | 2 | 文件路径或符号链接校验不足，恶意内容可能越界读写文件，严重时进一步执行代码。 | 升级 github.com/go-git/go-git/v5 到修复版本 5.19.2 |

### 6.5 内存安全（58 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2019-3829](https://nvd.nist.gov/vuln/detail/CVE-2019-3829) | libgnutls30 | 1 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 libgnutls30 到修复版本 3.5.8-5+deb9u5 |
| [CVE-2019-5827](https://nvd.nist.gov/vuln/detail/CVE-2019-5827) | libsqlite3-0 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2019-9936](https://nvd.nist.gov/vuln/detail/CVE-2019-9936) | libsqlite3-0 | 1 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2020-10543](https://nvd.nist.gov/vuln/detail/CVE-2020-10543) | libperl5.24, perl, perl-base, perl-modules-5.24 | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libperl5.24 到修复版本 5.24.1-3+deb9u7<br>升级 perl 到修复版本 5.24.1-3+deb9u7<br>升级 perl-base 到修复版本 5.24.1-3+deb9u7<br>升级 perl-modules-5.24 到修复版本 5.24.1-3+deb9u7 |
| [CVE-2020-10878](https://nvd.nist.gov/vuln/detail/CVE-2020-10878) | libperl5.24, perl, perl-base, perl-modules-5.24 | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libperl5.24 到修复版本 5.24.1-3+deb9u7<br>升级 perl 到修复版本 5.24.1-3+deb9u7<br>升级 perl-base 到修复版本 5.24.1-3+deb9u7<br>升级 perl-modules-5.24 到修复版本 5.24.1-3+deb9u7 |
| [CVE-2020-13630](https://nvd.nist.gov/vuln/detail/CVE-2020-13630) | libsqlite3-0 | 1 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2020-13871](https://nvd.nist.gov/vuln/detail/CVE-2020-13871) | libsqlite3-0 | 1 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2020-1712](https://nvd.nist.gov/vuln/detail/CVE-2020-1712) | libsystemd0, libudev1 | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 libsystemd0 到修复版本 232-25+deb9u14<br>升级 libudev1 到修复版本 232-25+deb9u14 |
| [CVE-2020-29361](https://nvd.nist.gov/vuln/detail/CVE-2020-29361) | libp11-kit0 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libp11-kit0 到修复版本 0.23.3-2+deb9u1 |
| [CVE-2020-36223](https://nvd.nist.gov/vuln/detail/CVE-2020-36223) | libldap-2.4-2, libldap-common | 2 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36225](https://nvd.nist.gov/vuln/detail/CVE-2020-36225) | libldap-2.4-2, libldap-common | 2 | 同一内存被重复释放，可能破坏堆结构并导致崩溃或代码执行。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2021-20305](https://nvd.nist.gov/vuln/detail/CVE-2021-20305) | libhogweed4, libnettle6 | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libhogweed4 到修复版本 3.3-1+deb9u1<br>升级 libnettle6 到修复版本 3.3-1+deb9u1 |
| [CVE-2021-23840](https://nvd.nist.gov/vuln/detail/CVE-2021-23840) | libcrypto1.1, libssl1.1, openssl | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libcrypto1.1 到修复版本 1.1.1j-r0<br>升级 libssl1.1 到修复版本 1.1.1j-r0<br>升级 openssl 到修复版本 1.1.0l-1~deb9u3 |
| [CVE-2021-3712](https://nvd.nist.gov/vuln/detail/CVE-2021-3712) | libcrypto1.1, libssl1.1, openssl | 4 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libcrypto1.1 到修复版本 1.1.1l-r0<br>升级 libssl1.1 到修复版本 1.1.1l-r0<br>升级 openssl 到修复版本 1.1.0l-1~deb9u4 |
| [CVE-2021-42378](https://nvd.nist.gov/vuln/detail/CVE-2021-42378) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42379](https://nvd.nist.gov/vuln/detail/CVE-2021-42379) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42380](https://nvd.nist.gov/vuln/detail/CVE-2021-42380) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42381](https://nvd.nist.gov/vuln/detail/CVE-2021-42381) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42382](https://nvd.nist.gov/vuln/detail/CVE-2021-42382) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42383](https://nvd.nist.gov/vuln/detail/CVE-2021-42383) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42384](https://nvd.nist.gov/vuln/detail/CVE-2021-42384) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42385](https://nvd.nist.gov/vuln/detail/CVE-2021-42385) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-42386](https://nvd.nist.gov/vuln/detail/CVE-2021-42386) | busybox, ssl_client | 2 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 busybox 到修复版本 1.31.1-r11<br>升级 ssl_client 到修复版本 1.31.1-r11 |
| [CVE-2021-43618](https://nvd.nist.gov/vuln/detail/CVE-2021-43618) | libgmp10 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libgmp10 到修复版本 2:6.1.2+dfsg-1+deb9u1 |
| [CVE-2022-1304](https://nvd.nist.gov/vuln/detail/CVE-2022-1304) | e2fslibs, e2fsprogs, libcomerr2, libss2 | 4 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 关注 e2fslibs 并等待上游修复版本<br>关注 e2fsprogs 并等待上游修复版本<br>关注 libcomerr2 并等待上游修复版本<br>关注 libss2 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2025-14087](https://nvd.nist.gov/vuln/detail/CVE-2025-14087) | glib2 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 glib2 到修复版本 2.68.4-19.el9_8.1 |
| [CVE-2025-26519](https://nvd.nist.gov/vuln/detail/CVE-2025-26519) | libc6-compat, musl, musl-utils | 3 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libc6-compat 到修复版本 1.2.3-r6<br>升级 musl 到修复版本 1.2.3-r6<br>升级 musl-utils 到修复版本 1.2.3-r6 |
| [CVE-2025-49794](https://nvd.nist.gov/vuln/detail/CVE-2025-49794) | libxml2 | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libxml2 到修复版本 2.13.9-r0 |
| [CVE-2025-64720](https://nvd.nist.gov/vuln/detail/CVE-2025-64720) | libpng | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libpng 到修复版本 1.6.51-r0 |
| [CVE-2025-65018](https://nvd.nist.gov/vuln/detail/CVE-2025-65018) | libpng | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libpng 到修复版本 1.6.51-r0 |
| [CVE-2025-66293](https://nvd.nist.gov/vuln/detail/CVE-2025-66293) | libpng | 2 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 libpng 到修复版本 1.6.53-r0 |
| [CVE-2025-68973](https://nvd.nist.gov/vuln/detail/CVE-2025-68973) | dirmngr, gnupg, gnupg-l10n, gnupg-utils, gnupg2, gpg, gpg-agent, gpg-wks-client, gpg-wks-server, gpgconf, gpgsm, gpgv | 12 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 dirmngr 到修复版本 2.2.27-3ubuntu2.5<br>升级 gnupg 到修复版本 2.2.27-3ubuntu2.5<br>升级 gnupg-l10n 到修复版本 2.2.27-3ubuntu2.5<br>升级 gnupg-utils 到修复版本 2.2.27-3ubuntu2.5<br>升级 gnupg2 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpg 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpg-agent 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpg-wks-client 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpg-wks-server 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpgconf 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpgsm 到修复版本 2.2.27-3ubuntu2.5<br>升级 gpgv 到修复版本 2.2.27-3ubuntu2.5 |
| [CVE-2025-69720](https://nvd.nist.gov/vuln/detail/CVE-2025-69720) | libtinfo6, ncurses-base, ncurses-bin | 3 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 libtinfo6 并等待上游修复版本<br>关注 ncurses-base 并等待上游修复版本<br>关注 ncurses-bin 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-11824](https://nvd.nist.gov/vuln/detail/CVE-2026-11824) | sqlite-libs | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 sqlite-libs 到修复版本 3.34.1-11.el9_8 |
| [CVE-2026-22184](https://nvd.nist.gov/vuln/detail/CVE-2026-22184) | zlib | 5 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 zlib 到修复版本 1.3.2-r0 |
| [CVE-2026-22695](https://nvd.nist.gov/vuln/detail/CVE-2026-22695) | libpng | 2 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 libpng 到修复版本 1.6.54-r0 |
| [CVE-2026-25210](https://nvd.nist.gov/vuln/detail/CVE-2026-25210) | libexpat1, libexpat | 3 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 libexpat1 并等待上游修复版本<br>升级 libexpat 到修复版本 2.7.4-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-25646](https://nvd.nist.gov/vuln/detail/CVE-2026-25646) | libpng | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libpng 到修复版本 1.6.55-r0 |
| [CVE-2026-27459](https://nvd.nist.gov/vuln/detail/CVE-2026-27459) | pyOpenSSL | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 pyOpenSSL 到修复版本 26.0.0 |
| [CVE-2026-28387](https://nvd.nist.gov/vuln/detail/CVE-2026-28387) | libcrypto3, libssl3 | 13 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 libcrypto3 到修复版本 3.5.6-r0<br>升级 libssl3 到修复版本 3.5.6-r0 |
| [CVE-2026-32316](https://nvd.nist.gov/vuln/detail/CVE-2026-32316) | jq | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 jq 到修复版本 1.8.2-r0 |
| [CVE-2026-33630](https://nvd.nist.gov/vuln/detail/CVE-2026-33630) | c-ares | 3 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 c-ares 到修复版本 1.34.8-r0 |
| [CVE-2026-33846](https://nvd.nist.gov/vuln/detail/CVE-2026-33846) | libgnutls30, gnutls | 2 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libgnutls30 到修复版本 3.7.9-2+deb12u7<br>升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-40200](https://nvd.nist.gov/vuln/detail/CVE-2026-40200) | musl, musl-utils | 18 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 musl 到修复版本 1.2.5-r12<br>升级 musl-utils 到修复版本 1.2.5-r12 |
| [CVE-2026-40356](https://nvd.nist.gov/vuln/detail/CVE-2026-40356) | krb5-libs | 1 | 边界校验不足导致越界读取，可能泄露进程内存信息或触发崩溃。 | 升级 krb5-libs 到修复版本 1.21.1-10.0.1.el9_8 |
| [CVE-2026-41992](https://nvd.nist.gov/vuln/detail/CVE-2026-41992) | gzip | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 gzip 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-42014](https://nvd.nist.gov/vuln/detail/CVE-2026-42014) | gnutls | 1 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42015](https://nvd.nist.gov/vuln/detail/CVE-2026-42015) | gnutls | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-45447](https://nvd.nist.gov/vuln/detail/CVE-2026-45447) | libcrypto3, libssl3, openssl, libssl3t64 | 19 | 释放后的内存仍被访问，特制输入可能导致进程崩溃、信息泄露或代码执行。 | 升级 libcrypto3 到修复版本 3.5.7-r0<br>升级 libssl3 到修复版本 3.5.7-r0<br>升级 openssl 到修复版本 3.0.2-0ubuntu1.25<br>升级 libssl3t64 到修复版本 3.0.13-0ubuntu3.11 |
| [CVE-2026-5260](https://nvd.nist.gov/vuln/detail/CVE-2026-5260) | gnutls | 1 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-55200](https://nvd.nist.gov/vuln/detail/CVE-2026-55200) | libssh2 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libssh2 到修复版本 1.11.1-r3 |
| [CVE-2026-57432](https://nvd.nist.gov/vuln/detail/CVE-2026-57432) | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-57433](https://nvd.nist.gov/vuln/detail/CVE-2026-57433) | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-57455](https://nvd.nist.gov/vuln/detail/CVE-2026-57455) | vim, vim-common, xxd | 3 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 vim 到修复版本 9.2.0699-r0<br>升级 vim-common 到修复版本 9.2.0699-r0<br>升级 xxd 到修复版本 9.2.0699-r0 |
| [CVE-2026-58050](https://nvd.nist.gov/vuln/detail/CVE-2026-58050) | libssh2-1 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libssh2-1 到修复版本 1.10.0-3+deb12u1 |
| [CVE-2026-73072](https://nvd.nist.gov/vuln/detail/CVE-2026-73072) | vim, vim-common, xxd | 3 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 vim 到修复版本 9.2.0854-r0<br>升级 vim-common 到修复版本 9.2.0854-r0<br>升级 xxd 到修复版本 9.2.0854-r0 |
| [CVE-2026-7598](https://nvd.nist.gov/vuln/detail/CVE-2026-7598) | libssh2-1 | 1 | 长度或整数边界处理不当导致内存越界/溢出，可能造成崩溃、信息泄露或代码执行。 | 升级 libssh2-1 到修复版本 1.10.0-3+deb12u1 |
| [CVE-2026-8925](https://nvd.nist.gov/vuln/detail/CVE-2026-8925) | curl, libcurl | 2 | 同一内存被重复释放，可能破坏堆结构并导致崩溃或代码执行。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0 |

### 6.6 密码/TLS（41 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2020-1967](https://nvd.nist.gov/vuln/detail/CVE-2020-1967) | libcrypto1.1, libssl1.1 | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libcrypto1.1 到修复版本 1.1.1g-r0<br>升级 libssl1.1 到修复版本 1.1.1g-r0 |
| [CVE-2020-25709](https://nvd.nist.gov/vuln/detail/CVE-2020-25709) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u6<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u6 |
| [CVE-2021-3450](https://nvd.nist.gov/vuln/detail/CVE-2021-3450) | libcrypto1.1, libssl1.1 | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libcrypto1.1 到修复版本 1.1.1k-r0<br>升级 libssl1.1 到修复版本 1.1.1k-r0 |
| [CVE-2021-3580](https://nvd.nist.gov/vuln/detail/CVE-2021-3580) | libhogweed4, libnettle6 | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libhogweed4 到修复版本 3.3-1+deb9u1<br>升级 libnettle6 到修复版本 3.3-1+deb9u1 |
| [CVE-2022-0778](https://nvd.nist.gov/vuln/detail/CVE-2022-0778) | libssl1.1, openssl | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libssl1.1 到修复版本 1.1.0l-1~deb9u5<br>升级 openssl 到修复版本 1.1.0l-1~deb9u5 |
| [CVE-2023-5363](https://nvd.nist.gov/vuln/detail/CVE-2023-5363) | libcrypto3, libssl3 | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libcrypto3 到修复版本 3.0.12-r0<br>升级 libssl3 到修复版本 3.0.12-r0 |
| [CVE-2024-6119](https://nvd.nist.gov/vuln/detail/CVE-2024-6119) | libcrypto3, libssl3 | 2 | TLS/证书校验或密码协议处理存在缺陷，可能导致错误信任、认证绕过、崩溃或敏感数据风险。 | 升级 libcrypto3 到修复版本 3.0.15-r0<br>升级 libssl3 到修复版本 3.0.15-r0 |
| [CVE-2025-22869](https://nvd.nist.gov/vuln/detail/CVE-2025-22869) | golang.org/x/crypto | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/crypto 到修复版本 0.35.0 |
| [CVE-2025-47913](https://nvd.nist.gov/vuln/detail/CVE-2025-47913) | golang.org/x/crypto | 6 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/crypto 到修复版本 0.43.0 |
| [CVE-2025-61729](https://nvd.nist.gov/vuln/detail/CVE-2025-61729) | stdlib | 10 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.24.11, 1.25.5 |
| [CVE-2025-69421](https://nvd.nist.gov/vuln/detail/CVE-2025-69421) | libcrypto3, libssl3 | 12 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libcrypto3 到修复版本 3.5.5-r0<br>升级 libssl3 到修复版本 3.5.5-r0 |
| [CVE-2026-14456](https://nvd.nist.gov/vuln/detail/CVE-2026-14456) | libcrypto3, libssl3, openssl | 15 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libcrypto3 到修复版本 3.5.8-r0<br>升级 libssl3 到修复版本 3.5.8-r0<br>升级 openssl 到修复版本 3.5.8-r0 |
| [CVE-2026-27145](https://nvd.nist.gov/vuln/detail/CVE-2026-27145) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.11, 1.26.4 |
| [CVE-2026-28388](https://nvd.nist.gov/vuln/detail/CVE-2026-28388) | libcrypto3, libssl3 | 13 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libcrypto3 到修复版本 3.5.6-r0<br>升级 libssl3 到修复版本 3.5.6-r0 |
| [CVE-2026-28389](https://nvd.nist.gov/vuln/detail/CVE-2026-28389) | libcrypto3, libssl3 | 13 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libcrypto3 到修复版本 3.5.6-r0<br>升级 libssl3 到修复版本 3.5.6-r0 |
| [CVE-2026-28390](https://nvd.nist.gov/vuln/detail/CVE-2026-28390) | libcrypto3, libssl3 | 13 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libcrypto3 到修复版本 3.5.6-r0<br>升级 libssl3 到修复版本 3.5.6-r0 |
| [CVE-2026-32280](https://nvd.nist.gov/vuln/detail/CVE-2026-32280) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.9, 1.26.2 |
| [CVE-2026-32281](https://nvd.nist.gov/vuln/detail/CVE-2026-32281) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.9, 1.26.2 |
| [CVE-2026-32283](https://nvd.nist.gov/vuln/detail/CVE-2026-32283) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.9, 1.26.2 |
| [CVE-2026-33810](https://nvd.nist.gov/vuln/detail/CVE-2026-33810) | stdlib | 2 | TLS/证书校验或密码协议处理存在缺陷，可能导致错误信任、认证绕过、崩溃或敏感数据风险。 | 升级 stdlib 到修复版本 1.26.2 |
| [CVE-2026-3832](https://nvd.nist.gov/vuln/detail/CVE-2026-3832) | gnutls | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-3833](https://nvd.nist.gov/vuln/detail/CVE-2026-3833) | libgnutls30, gnutls | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libgnutls30 到修复版本 3.7.9-2+deb12u7<br>升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-39828](https://nvd.nist.gov/vuln/detail/CVE-2026-39828) | golang.org/x/crypto | 7 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-39829](https://nvd.nist.gov/vuln/detail/CVE-2026-39829) | golang.org/x/crypto | 7 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-39830](https://nvd.nist.gov/vuln/detail/CVE-2026-39830) | golang.org/x/crypto | 7 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-39831](https://nvd.nist.gov/vuln/detail/CVE-2026-39831) | golang.org/x/crypto | 7 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-39832](https://nvd.nist.gov/vuln/detail/CVE-2026-39832) | golang.org/x/crypto | 7 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-39835](https://nvd.nist.gov/vuln/detail/CVE-2026-39835) | golang.org/x/crypto | 7 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-42009](https://nvd.nist.gov/vuln/detail/CVE-2026-42009) | libgnutls30, gnutls | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libgnutls30 到修复版本 3.7.9-2+deb12u7<br>升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42011](https://nvd.nist.gov/vuln/detail/CVE-2026-42011) | gnutls | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42012](https://nvd.nist.gov/vuln/detail/CVE-2026-42012) | gnutls | 1 | TLS/证书校验或密码协议处理存在缺陷，可能导致错误信任、认证绕过、崩溃或敏感数据风险。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42013](https://nvd.nist.gov/vuln/detail/CVE-2026-42013) | gnutls | 1 | TLS/证书校验或密码协议处理存在缺陷，可能导致错误信任、认证绕过、崩溃或敏感数据风险。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-42508](https://nvd.nist.gov/vuln/detail/CVE-2026-42508) | golang.org/x/crypto | 7 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-46597](https://nvd.nist.gov/vuln/detail/CVE-2026-46597) | golang.org/x/crypto | 7 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/crypto 到修复版本 0.52.0 |
| [CVE-2026-48815](https://nvd.nist.gov/vuln/detail/CVE-2026-48815) | sigstore | 1 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 升级 sigstore 到修复版本 4.1.1 |
| [CVE-2026-5419](https://nvd.nist.gov/vuln/detail/CVE-2026-5419) | gnutls | 1 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 gnutls 到修复版本 3.8.10-4.el9_8 |
| [CVE-2026-56862](https://nvd.nist.gov/vuln/detail/CVE-2026-56862) | stdlib | 19 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-69247](https://nvd.nist.gov/vuln/detail/CVE-2026-69247) | cryptography | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 cryptography 到修复版本 50.0.0 |
| [CVE-2026-69249](https://nvd.nist.gov/vuln/detail/CVE-2026-69249) | cryptography | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 cryptography 到修复版本 49.0.0 |
| [CVE-2026-8286](https://nvd.nist.gov/vuln/detail/CVE-2026-8286) | curl, libcurl, libcurl3-gnutls | 5 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0<br>关注 libcurl3-gnutls 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [GHSA-537c-gmf6-5ccf](https://github.com/advisories/GHSA-537c-gmf6-5ccf) | cryptography | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 cryptography 到修复版本 48.0.1 |

### 6.7 信息泄露（6 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2018-1000858](https://nvd.nist.gov/vuln/detail/CVE-2018-1000858) | dirmngr, gnupg, gnupg-agent, gpgv | 4 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 关注 dirmngr 并等待上游修复版本<br>关注 gnupg 并等待上游修复版本<br>关注 gnupg-agent 并等待上游修复版本<br>关注 gpgv 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-22801](https://nvd.nist.gov/vuln/detail/CVE-2026-22801) | libpng | 2 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 libpng 到修复版本 1.6.54-r0 |
| [CVE-2026-3783](https://nvd.nist.gov/vuln/detail/CVE-2026-3783) | curl, libcurl | 2 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 curl 到修复版本 7.76.1-40.el9_8.5<br>升级 libcurl 到修复版本 7.76.1-40.el9_8.5 |
| [CVE-2026-44431](https://nvd.nist.gov/vuln/detail/CVE-2026-44431) | urllib3 | 1 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 urllib3 到修复版本 2.7.0 |
| [CVE-2026-6276](https://nvd.nist.gov/vuln/detail/CVE-2026-6276) | libcurl3-gnutls | 1 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 关注 libcurl3-gnutls 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-8927](https://nvd.nist.gov/vuln/detail/CVE-2026-8927) | curl, libcurl, libcurl3-gnutls | 3 | 敏感信息处理不当，攻击者可能读取不应暴露的数据、内存内容或凭据。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0<br>关注 libcurl3-gnutls 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |

### 6.8 拒绝服务（48 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2018-8740](https://nvd.nist.gov/vuln/detail/CVE-2018-8740) | libsqlite3-0 | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2020-11655](https://nvd.nist.gov/vuln/detail/CVE-2020-11655) | libsqlite3-0 | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2020-12243](https://nvd.nist.gov/vuln/detail/CVE-2020-12243) | libldap-2.4-2, libldap-common | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u4<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u4 |
| [CVE-2020-12723](https://nvd.nist.gov/vuln/detail/CVE-2020-12723) | libperl5.24, perl, perl-base, perl-modules-5.24 | 4 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libperl5.24 到修复版本 5.24.1-3+deb9u7<br>升级 perl 到修复版本 5.24.1-3+deb9u7<br>升级 perl-base 到修复版本 5.24.1-3+deb9u7<br>升级 perl-modules-5.24 到修复版本 5.24.1-3+deb9u7 |
| [CVE-2020-36226](https://nvd.nist.gov/vuln/detail/CVE-2020-36226) | libldap-2.4-2, libldap-common | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2023-37788](https://nvd.nist.gov/vuln/detail/CVE-2023-37788) | github.com/elazarl/goproxy | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 github.com/elazarl/goproxy 到修复版本 0.0.0-20230731152917-f99041a5c027 |
| [CVE-2023-45288](https://nvd.nist.gov/vuln/detail/CVE-2023-45288) | golang.org/x/net, stdlib | 4 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/net 到修复版本 0.23.0<br>升级 stdlib 到修复版本 1.21.9, 1.22.2 |
| [CVE-2023-49568](https://nvd.nist.gov/vuln/detail/CVE-2023-49568) | github.com/go-git/go-git/v5 | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 github.com/go-git/go-git/v5 到修复版本 5.11.0 |
| [CVE-2024-21538](https://nvd.nist.gov/vuln/detail/CVE-2024-21538) | cross-spawn | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 cross-spawn 到修复版本 7.0.5, 6.0.6 |
| [CVE-2024-34156](https://nvd.nist.gov/vuln/detail/CVE-2024-34156) | stdlib | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.22.7, 1.23.1 |
| [CVE-2025-21614](https://nvd.nist.gov/vuln/detail/CVE-2025-21614) | github.com/go-git/go-git/v5 | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 github.com/go-git/go-git/v5 到修复版本 5.13.0 |
| [CVE-2025-49795](https://nvd.nist.gov/vuln/detail/CVE-2025-49795) | libxml2 | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libxml2 到修复版本 2.13.9-r0 |
| [CVE-2025-49796](https://nvd.nist.gov/vuln/detail/CVE-2025-49796) | libxml2 | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libxml2 到修复版本 2.13.9-r0 |
| [CVE-2025-52881](https://nvd.nist.gov/vuln/detail/CVE-2025-52881) | github.com/opencontainers/selinux | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 github.com/opencontainers/selinux 到修复版本 1.13.0 |
| [CVE-2026-11352](https://nvd.nist.gov/vuln/detail/CVE-2026-11352) | curl, libcurl | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0 |
| [CVE-2026-11586](https://nvd.nist.gov/vuln/detail/CVE-2026-11586) | curl, libcurl | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0 |
| [CVE-2026-13149](https://nvd.nist.gov/vuln/detail/CVE-2026-13149) | brace-expansion | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 brace-expansion 到修复版本 5.0.7, 1.1.16, 2.1.2 |
| [CVE-2026-14257](https://nvd.nist.gov/vuln/detail/CVE-2026-14257) | brace-expansion | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 brace-expansion 到修复版本 5.0.8, 3.0.3, 2.1.3, 1.1.17 |
| [CVE-2026-26996](https://nvd.nist.gov/vuln/detail/CVE-2026-26996) | minimatch | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 minimatch 到修复版本 10.2.1, 9.0.6, 8.0.5, 7.4.7, 6.2.1, 5.1.7, 4.2.4, 3.1.3 |
| [CVE-2026-27135](https://nvd.nist.gov/vuln/detail/CVE-2026-27135) | nghttp2-libs | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 nghttp2-libs 到修复版本 1.68.1 |
| [CVE-2026-27903](https://nvd.nist.gov/vuln/detail/CVE-2026-27903) | minimatch | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 minimatch 到修复版本 10.2.3, 9.0.7, 8.0.6, 7.4.8, 6.2.2, 5.1.8, 4.2.5, 3.1.3 |
| [CVE-2026-27904](https://nvd.nist.gov/vuln/detail/CVE-2026-27904) | minimatch | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 minimatch 到修复版本 10.2.3, 9.0.7, 8.0.6, 7.4.8, 6.2.2, 5.1.8, 4.2.5, 3.1.4 |
| [CVE-2026-29181](https://nvd.nist.gov/vuln/detail/CVE-2026-29181) | go.opentelemetry.io/otel | 4 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 go.opentelemetry.io/otel 到修复版本 1.41.0 |
| [CVE-2026-33811](https://nvd.nist.gov/vuln/detail/CVE-2026-33811) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.10, 1.26.3 |
| [CVE-2026-33814](https://nvd.nist.gov/vuln/detail/CVE-2026-33814) | golang.org/x/net, stdlib | 29 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/net 到修复版本 0.53.0<br>升级 stdlib 到修复版本 1.25.10, 1.26.3 |

| [CVE-2026-33818](https://nvd.nist.gov/vuln/detail/CVE-2026-33818) | stdlib | 19 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-39820](https://nvd.nist.gov/vuln/detail/CVE-2026-39820) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.10, 1.26.3 |
| [CVE-2026-39836](https://nvd.nist.gov/vuln/detail/CVE-2026-39836) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.10, 1.26.3 |
| [CVE-2026-40164](https://nvd.nist.gov/vuln/detail/CVE-2026-40164) | jq | 4 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 jq 到修复版本 1.8.2-r0 |
| [CVE-2026-40355](https://nvd.nist.gov/vuln/detail/CVE-2026-40355) | krb5-libs | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 krb5-libs 到修复版本 1.21.1-10.0.1.el9_8 |
| [CVE-2026-42154](https://nvd.nist.gov/vuln/detail/CVE-2026-42154) | github.com/prometheus/prometheus | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 github.com/prometheus/prometheus 到修复版本 0.311.3, 0.305.2 |
| [CVE-2026-42499](https://nvd.nist.gov/vuln/detail/CVE-2026-42499) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.10, 1.26.3 |
| [CVE-2026-42504](https://nvd.nist.gov/vuln/detail/CVE-2026-42504) | stdlib | 18 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.11, 1.26.4 |
| [CVE-2026-44432](https://nvd.nist.gov/vuln/detail/CVE-2026-44432) | urllib3 | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 urllib3 到修复版本 2.7.0 |
| [CVE-2026-45186](https://nvd.nist.gov/vuln/detail/CVE-2026-45186) | libexpat1, libexpat | 3 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 关注 libexpat1 并等待上游修复版本<br>升级 libexpat 到修复版本 2.8.1-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-46600](https://nvd.nist.gov/vuln/detail/CVE-2026-46600) | golang.org/x/net, stdlib | 15 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/net 到修复版本 0.56.0<br>升级 stdlib 到修复版本 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-53612](https://nvd.nist.gov/vuln/detail/CVE-2026-53612) | libuuid | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libuuid 到修复版本 2.41.6-r0 |
| [CVE-2026-55199](https://nvd.nist.gov/vuln/detail/CVE-2026-55199) | libssh2 | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libssh2 到修复版本 1.11.1-r3 |
| [CVE-2026-56852](https://nvd.nist.gov/vuln/detail/CVE-2026-56852) | golang.org/x/text | 12 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 golang.org/x/text 到修复版本 0.39.0 |
| [CVE-2026-56853](https://nvd.nist.gov/vuln/detail/CVE-2026-56853) | stdlib | 19 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-56859](https://nvd.nist.gov/vuln/detail/CVE-2026-56859) | stdlib | 19 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-56860](https://nvd.nist.gov/vuln/detail/CVE-2026-56860) | stdlib | 19 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-59874](https://nvd.nist.gov/vuln/detail/CVE-2026-59874) | tar | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 tar 到修复版本 7.5.18 |
| [CVE-2026-60000](https://nvd.nist.gov/vuln/detail/CVE-2026-60000) | openssh-client-common, openssh-client-default, openssh-keygen | 3 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 openssh-client-common 到修复版本 10.3_p1-r1<br>升级 openssh-client-default 到修复版本 10.3_p1-r1<br>升级 openssh-keygen 到修复版本 10.3_p1-r1 |
| [CVE-2026-6732](https://nvd.nist.gov/vuln/detail/CVE-2026-6732) | libxml2 | 2 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 libxml2 到修复版本 2.13.9-r1 |
| [CVE-2026-69152](https://nvd.nist.gov/vuln/detail/CVE-2026-69152) | brace-expansion | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 brace-expansion 到修复版本 1.1.18, 2.1.4, 3.0.6, 5.0.9 |
| [CVE-2026-73566](https://nvd.nist.gov/vuln/detail/CVE-2026-73566) | tar | 1 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 升级 tar 到修复版本 7.5.21 |
| [CVE-2026-9538](https://nvd.nist.gov/vuln/detail/CVE-2026-9538) | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 异常输入可造成崩溃、死循环或资源耗尽，导致服务拒绝服务。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |

### 6.9 完整性/供应链校验（4 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2020-16156](https://nvd.nist.gov/vuln/detail/CVE-2020-16156) | libperl5.24, perl, perl-base, perl-modules-5.24 | 4 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 关注 libperl5.24 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.24 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-12064](https://nvd.nist.gov/vuln/detail/CVE-2026-12064) | curl, libcurl, libcurl3-gnutls | 3 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0<br>关注 libcurl3-gnutls 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-33487](https://nvd.nist.gov/vuln/detail/CVE-2026-33487) | github.com/russellhaering/goxmldsig | 1 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 升级 github.com/russellhaering/goxmldsig 到修复版本 1.6.0 |
| [CVE-2026-56865](https://nvd.nist.gov/vuln/detail/CVE-2026-56865) | golang.org/x/mod | 2 | 完整性或校验逻辑存在缺陷，恶意数据可能绕过验证或造成错误处理。 | 升级 golang.org/x/mod 到修复版本 0.40.0 |

### 6.10 输入校验与其他（87 个）

| 漏洞编号 | 影响包 | 资源命中 | 中文问题原因 | 修改建议 |
|---|---|---:|---|---|
| [CVE-2016-2779](https://nvd.nist.gov/vuln/detail/CVE-2016-2779) | bsdutils, libblkid1, libfdisk1, libmount1, libsmartcols1, libuuid1, mount, util-linux | 8 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 bsdutils 并等待上游修复版本<br>关注 libblkid1 并等待上游修复版本<br>关注 libfdisk1 并等待上游修复版本<br>关注 libmount1 并等待上游修复版本<br>关注 libsmartcols1 并等待上游修复版本<br>关注 libuuid1 并等待上游修复版本<br>关注 mount 并等待上游修复版本<br>关注 util-linux 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2017-20002](https://nvd.nist.gov/vuln/detail/CVE-2017-20002) | login, passwd | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 login 到修复版本 1:4.4-4.1+deb9u1<br>升级 passwd 到修复版本 1:4.4-4.1+deb9u1 |
| [CVE-2018-12886](https://nvd.nist.gov/vuln/detail/CVE-2018-12886) | gcc-6-base, libgcc1, libstdc++6 | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 gcc-6-base 并等待上游修复版本<br>关注 libgcc1 并等待上游修复版本<br>关注 libstdc++6 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2018-20346](https://nvd.nist.gov/vuln/detail/CVE-2018-20346) | libsqlite3-0 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2018-20506](https://nvd.nist.gov/vuln/detail/CVE-2018-20506) | libsqlite3-0 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2018-25032](https://nvd.nist.gov/vuln/detail/CVE-2018-25032) | zlib1g | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 zlib1g 到修复版本 1:1.2.8.dfsg-5+deb9u1 |
| [CVE-2019-20218](https://nvd.nist.gov/vuln/detail/CVE-2019-20218) | libsqlite3-0 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u3 |
| [CVE-2019-3843](https://nvd.nist.gov/vuln/detail/CVE-2019-3843) | libsystemd0, libudev1 | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libsystemd0 并等待上游修复版本<br>关注 libudev1 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2019-3844](https://nvd.nist.gov/vuln/detail/CVE-2019-3844) | libsystemd0, libudev1 | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libsystemd0 并等待上游修复版本<br>关注 libudev1 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2019-9937](https://nvd.nist.gov/vuln/detail/CVE-2019-9937) | libsqlite3-0 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libsqlite3-0 到修复版本 3.16.2-5+deb9u2 |
| [CVE-2020-25692](https://nvd.nist.gov/vuln/detail/CVE-2020-25692) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u5<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u5 |
| [CVE-2020-25710](https://nvd.nist.gov/vuln/detail/CVE-2020-25710) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u6<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u6 |
| [CVE-2020-36221](https://nvd.nist.gov/vuln/detail/CVE-2020-36221) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36222](https://nvd.nist.gov/vuln/detail/CVE-2020-36222) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36224](https://nvd.nist.gov/vuln/detail/CVE-2020-36224) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36227](https://nvd.nist.gov/vuln/detail/CVE-2020-36227) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36228](https://nvd.nist.gov/vuln/detail/CVE-2020-36228) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36229](https://nvd.nist.gov/vuln/detail/CVE-2020-36229) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2020-36230](https://nvd.nist.gov/vuln/detail/CVE-2020-36230) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u7<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u7 |
| [CVE-2021-27212](https://nvd.nist.gov/vuln/detail/CVE-2021-27212) | libldap-2.4-2, libldap-common | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libldap-2.4-2 到修复版本 2.4.44+dfsg-5+deb9u8<br>升级 libldap-common 到修复版本 2.4.44+dfsg-5+deb9u8 |
| [CVE-2021-28831](https://nvd.nist.gov/vuln/detail/CVE-2021-28831) | busybox, ssl_client | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 busybox 到修复版本 1.31.1-r10<br>升级 ssl_client 到修复版本 1.31.1-r10 |
| [CVE-2021-30139](https://nvd.nist.gov/vuln/detail/CVE-2021-30139) | apk-tools | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 apk-tools 到修复版本 2.10.6-r0 |
| [CVE-2021-33560](https://nvd.nist.gov/vuln/detail/CVE-2021-33560) | libgcrypt20 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libgcrypt20 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2022-1271](https://nvd.nist.gov/vuln/detail/CVE-2022-1271) | gzip, liblzma5 | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 gzip 到修复版本 1.6-5+deb9u1<br>升级 liblzma5 到修复版本 5.2.2-1.2+deb9u1 |
| [CVE-2022-24407](https://nvd.nist.gov/vuln/detail/CVE-2022-24407) | libsasl2-2, libsasl2-modules-db | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libsasl2-2 到修复版本 2.1.27~101-g0780600+dfsg-3+deb9u2<br>升级 libsasl2-modules-db 到修复版本 2.1.27~101-g0780600+dfsg-3+deb9u2 |
| [CVE-2022-29458](https://nvd.nist.gov/vuln/detail/CVE-2022-29458) | libncurses5, libncursesw5, libtinfo5, ncurses-base, ncurses-bin | 5 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libncurses5 并等待上游修复版本<br>关注 libncursesw5 并等待上游修复版本<br>关注 libtinfo5 并等待上游修复版本<br>关注 ncurses-base 并等待上游修复版本<br>关注 ncurses-bin 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2022-41723](https://nvd.nist.gov/vuln/detail/CVE-2022-41723) | golang.org/x/net | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/net 到修复版本 0.7.0 |
| [CVE-2023-2801](https://nvd.nist.gov/vuln/detail/CVE-2023-2801) | github.com/grafana/grafana | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/grafana/grafana 到修复版本 9.4.12, 9.5.3 |
| [CVE-2023-29403](https://nvd.nist.gov/vuln/detail/CVE-2023-29403) | stdlib | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 stdlib 到修复版本 1.19.10, 1.20.5 |
| [CVE-2023-2953](https://nvd.nist.gov/vuln/detail/CVE-2023-2953) | libldap-2.5-0 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libldap-2.5-0 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2023-39325](https://nvd.nist.gov/vuln/detail/CVE-2023-39325) | golang.org/x/net, stdlib | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/net 到修复版本 0.17.0<br>升级 stdlib 到修复版本 1.20.10, 1.21.3 |
| [CVE-2023-45283](https://nvd.nist.gov/vuln/detail/CVE-2023-45283) | stdlib | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 stdlib 到修复版本 1.20.11, 1.21.4, 1.20.12, 1.21.5 |
| [CVE-2024-1442](https://nvd.nist.gov/vuln/detail/CVE-2024-1442) | github.com/grafana/grafana | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/grafana/grafana 到修复版本 9.5.7, 10.0.12, 10.1.8, 10.2.5, 10.3.4 |
| [CVE-2024-45338](https://nvd.nist.gov/vuln/detail/CVE-2024-45338) | golang.org/x/net | 6 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/net 到修复版本 0.33.0 |
| [CVE-2025-22868](https://nvd.nist.gov/vuln/detail/CVE-2025-22868) | golang.org/x/oauth2 | 6 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/oauth2 到修复版本 0.27.0 |
| [CVE-2025-30153](https://nvd.nist.gov/vuln/detail/CVE-2025-30153) | github.com/getkin/kin-openapi | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/getkin/kin-openapi 到修复版本 0.131.0 |
| [CVE-2025-30204](https://nvd.nist.gov/vuln/detail/CVE-2025-30204) | github.com/golang-jwt/jwt, github.com/golang-jwt/jwt/v4 | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 github.com/golang-jwt/jwt 并等待上游修复版本<br>升级 github.com/golang-jwt/jwt/v4 到修复版本 4.5.2<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2025-59375](https://nvd.nist.gov/vuln/detail/CVE-2025-59375) | libexpat1, libexpat | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libexpat1 并等待上游修复版本<br>升级 libexpat 到修复版本 2.7.2-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2025-61726](https://nvd.nist.gov/vuln/detail/CVE-2025-61726) | stdlib | 10 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 stdlib 到修复版本 1.24.12, 1.25.6 |
| [CVE-2025-65637](https://nvd.nist.gov/vuln/detail/CVE-2025-65637) | github.com/sirupsen/logrus | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/sirupsen/logrus 到修复版本 1.8.3, 1.9.1, 1.9.3 |
| [CVE-2026-11331](https://nvd.nist.gov/vuln/detail/CVE-2026-11331) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-11605](https://nvd.nist.gov/vuln/detail/CVE-2026-11605) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-11622](https://nvd.nist.gov/vuln/detail/CVE-2026-11622) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-11721](https://nvd.nist.gov/vuln/detail/CVE-2026-11721) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-11822](https://nvd.nist.gov/vuln/detail/CVE-2026-11822) | sqlite-libs | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 sqlite-libs 到修复版本 3.34.1-11.el9_8 |
| [CVE-2026-12617](https://nvd.nist.gov/vuln/detail/CVE-2026-12617) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-13204](https://nvd.nist.gov/vuln/detail/CVE-2026-13204) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-13321](https://nvd.nist.gov/vuln/detail/CVE-2026-13321) | bind-libs, bind-tools | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 bind-libs 到修复版本 9.20.26-r0<br>升级 bind-tools 到修复版本 9.20.26-r0 |
| [CVE-2026-25679](https://nvd.nist.gov/vuln/detail/CVE-2026-25679) | stdlib | 18 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 stdlib 到修复版本 1.25.8, 1.26.1 |
| [CVE-2026-25681](https://nvd.nist.gov/vuln/detail/CVE-2026-25681) | golang.org/x/net | 12 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/net 到修复版本 0.55.0 |
| [CVE-2026-27136](https://nvd.nist.gov/vuln/detail/CVE-2026-27136) | golang.org/x/net | 12 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/net 到修复版本 0.55.0 |
| [CVE-2026-31802](https://nvd.nist.gov/vuln/detail/CVE-2026-31802) | tar | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 tar 到修复版本 7.5.11 |
| [CVE-2026-39883](https://nvd.nist.gov/vuln/detail/CVE-2026-39883) | go.opentelemetry.io/otel/sdk | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 go.opentelemetry.io/otel/sdk 到修复版本 1.43.0 |
| [CVE-2026-41567](https://nvd.nist.gov/vuln/detail/CVE-2026-41567) | github.com/docker/docker | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 github.com/docker/docker 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-42306](https://nvd.nist.gov/vuln/detail/CVE-2026-42306) | github.com/docker/docker | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 github.com/docker/docker 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-45022](https://nvd.nist.gov/vuln/detail/CVE-2026-45022) | github.com/go-git/go-git/v5 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/go-git/go-git/v5 到修复版本 5.19.0 |
| [CVE-2026-48962](https://nvd.nist.gov/vuln/detail/CVE-2026-48962) | libperl5.36, perl, perl-base, perl-modules-5.36 | 4 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 libperl5.36 并等待上游修复版本<br>关注 perl 并等待上游修复版本<br>关注 perl-base 并等待上游修复版本<br>关注 perl-modules-5.36 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-50151](https://nvd.nist.gov/vuln/detail/CVE-2026-50151) | oras.land/oras-go/v2 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 oras.land/oras-go/v2 到修复版本 2.6.1 |
| [CVE-2026-53488](https://nvd.nist.gov/vuln/detail/CVE-2026-53488) | github.com/containerd/containerd/v2 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/containerd/containerd/v2 到修复版本 2.0.10, 2.1.9, 2.2.5, 2.3.2 |
| [CVE-2026-53489](https://nvd.nist.gov/vuln/detail/CVE-2026-53489) | github.com/containerd/containerd/v2 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/containerd/containerd/v2 到修复版本 2.1.9, 2.2.5, 2.3.2 |
| [CVE-2026-53492](https://nvd.nist.gov/vuln/detail/CVE-2026-53492) | github.com/containerd/containerd/v2 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/containerd/containerd/v2 到修复版本 2.1.9, 2.2.5, 2.3.2 |
| [CVE-2026-53613](https://nvd.nist.gov/vuln/detail/CVE-2026-53613) | bsdutils, libblkid1, libmount1, libsmartcols1, libuuid1, mount, util-linux, util-linux-extra, libuuid | 10 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 bsdutils 并等待上游修复版本<br>关注 libblkid1 并等待上游修复版本<br>关注 libmount1 并等待上游修复版本<br>关注 libsmartcols1 并等待上游修复版本<br>关注 libuuid1 并等待上游修复版本<br>关注 mount 并等待上游修复版本<br>关注 util-linux 并等待上游修复版本<br>关注 util-linux-extra 并等待上游修复版本<br>升级 libuuid 到修复版本 2.41.6-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-53614](https://nvd.nist.gov/vuln/detail/CVE-2026-53614) | libuuid | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libuuid 到修复版本 2.41.6-r0 |
| [CVE-2026-54370](https://nvd.nist.gov/vuln/detail/CVE-2026-54370) | libacl | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 libacl 到修复版本 2.4.0-1.el9_8 |
| [CVE-2026-56858](https://nvd.nist.gov/vuln/detail/CVE-2026-56858) | stdlib | 19 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 stdlib 到修复版本 1.25.13, 1.26.6, 1.27.0-rc.3 |
| [CVE-2026-56864](https://nvd.nist.gov/vuln/detail/CVE-2026-56864) | golang.org/x/mod | 2 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 golang.org/x/mod 到修复版本 0.40.0 |
| [CVE-2026-57453](https://nvd.nist.gov/vuln/detail/CVE-2026-57453) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0680-r0<br>升级 vim-common 到修复版本 9.2.0680-r0<br>升级 xxd 到修复版本 9.2.0680-r0 |
| [CVE-2026-57456](https://nvd.nist.gov/vuln/detail/CVE-2026-57456) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0699-r0<br>升级 vim-common 到修复版本 9.2.0699-r0<br>升级 xxd 到修复版本 9.2.0699-r0 |
| [CVE-2026-58016](https://nvd.nist.gov/vuln/detail/CVE-2026-58016) | glib2 | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 glib2 到修复版本 2.68.4-19.el9_8.2 |
| [CVE-2026-59856](https://nvd.nist.gov/vuln/detail/CVE-2026-59856) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0747-r0<br>升级 vim-common 到修复版本 9.2.0747-r0<br>升级 xxd 到修复版本 9.2.0747-r0 |
| [CVE-2026-59858](https://nvd.nist.gov/vuln/detail/CVE-2026-59858) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0735-r0<br>升级 vim-common 到修复版本 9.2.0735-r0<br>升级 xxd 到修复版本 9.2.0735-r0 |
| [CVE-2026-59999](https://nvd.nist.gov/vuln/detail/CVE-2026-59999) | openssh-client-common, openssh-client-default, openssh-keygen | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 openssh-client-common 到修复版本 10.3_p1-r1<br>升级 openssh-client-default 到修复版本 10.3_p1-r1<br>升级 openssh-keygen 到修复版本 10.3_p1-r1 |
| [CVE-2026-69192](https://nvd.nist.gov/vuln/detail/CVE-2026-69192) | ip-address | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 ip-address 到修复版本 10.3.1 |
| [CVE-2026-73076](https://nvd.nist.gov/vuln/detail/CVE-2026-73076) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0854-r0<br>升级 vim-common 到修复版本 9.2.0854-r0<br>升级 xxd 到修复版本 9.2.0854-r0 |
| [CVE-2026-73077](https://nvd.nist.gov/vuln/detail/CVE-2026-73077) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0843-r0<br>升级 vim-common 到修复版本 9.2.0843-r0<br>升级 xxd 到修复版本 9.2.0843-r0 |
| [CVE-2026-73078](https://nvd.nist.gov/vuln/detail/CVE-2026-73078) | vim, vim-common, xxd | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 vim 到修复版本 9.2.0843-r0<br>升级 vim-common 到修复版本 9.2.0843-r0<br>升级 xxd 到修复版本 9.2.0843-r0 |
| [CVE-2026-76642](https://nvd.nist.gov/vuln/detail/CVE-2026-76642) | bsdutils, libblkid1, libmount1, libsmartcols1, libuuid1, mount, util-linux, util-linux-extra, libuuid | 10 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 bsdutils 并等待上游修复版本<br>关注 libblkid1 并等待上游修复版本<br>关注 libmount1 并等待上游修复版本<br>关注 libsmartcols1 并等待上游修复版本<br>关注 libuuid1 并等待上游修复版本<br>关注 mount 并等待上游修复版本<br>关注 util-linux 并等待上游修复版本<br>关注 util-linux-extra 并等待上游修复版本<br>升级 libuuid 到修复版本 2.41.6-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-76905](https://nvd.nist.gov/vuln/detail/CVE-2026-76905) | github.com/getkin/kin-openapi | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 github.com/getkin/kin-openapi 到修复版本 0.141.0 |
| [CVE-2026-78408](https://nvd.nist.gov/vuln/detail/CVE-2026-78408) | bsdutils, libblkid1, libmount1, libsmartcols1, libuuid1, mount, util-linux, util-linux-extra, libuuid | 10 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 bsdutils 并等待上游修复版本<br>关注 libblkid1 并等待上游修复版本<br>关注 libmount1 并等待上游修复版本<br>关注 libsmartcols1 并等待上游修复版本<br>关注 libuuid1 并等待上游修复版本<br>关注 mount 并等待上游修复版本<br>关注 util-linux 并等待上游修复版本<br>关注 util-linux-extra 并等待上游修复版本<br>升级 libuuid 到修复版本 2.41.6-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-78409](https://nvd.nist.gov/vuln/detail/CVE-2026-78409) | bsdutils, libblkid1, libmount1, libsmartcols1, libuuid1, mount, util-linux, util-linux-extra | 8 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 bsdutils 并等待上游修复版本<br>关注 libblkid1 并等待上游修复版本<br>关注 libmount1 并等待上游修复版本<br>关注 libsmartcols1 并等待上游修复版本<br>关注 libuuid1 并等待上游修复版本<br>关注 mount 并等待上游修复版本<br>关注 util-linux 并等待上游修复版本<br>关注 util-linux-extra 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-78410](https://nvd.nist.gov/vuln/detail/CVE-2026-78410) | bsdutils, libblkid1, libmount1, libsmartcols1, libuuid1, mount, util-linux, util-linux-extra, libuuid | 10 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 关注 bsdutils 并等待上游修复版本<br>关注 libblkid1 并等待上游修复版本<br>关注 libmount1 并等待上游修复版本<br>关注 libsmartcols1 并等待上游修复版本<br>关注 libuuid1 并等待上游修复版本<br>关注 mount 并等待上游修复版本<br>关注 util-linux 并等待上游修复版本<br>关注 util-linux-extra 并等待上游修复版本<br>升级 libuuid 到修复版本 2.41.6-r0<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-84304](https://nvd.nist.gov/vuln/detail/CVE-2026-84304) | google.golang.org/grpc | 7 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 google.golang.org/grpc 到修复版本 1.83.1 |
| [CVE-2026-8458](https://nvd.nist.gov/vuln/detail/CVE-2026-8458) | curl, libcurl, libcurl3-gnutls | 3 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0<br>关注 libcurl3-gnutls 并等待上游修复版本<br>临时措施：优先升级基础镜像或移除无用包；无法处理时限制外部输入/网络暴露并设置例外到期时间。 |
| [CVE-2026-9496](https://nvd.nist.gov/vuln/detail/CVE-2026-9496) | pacote | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 pacote 到修复版本 21.5.1 |
| [CVE-2026-9547](https://nvd.nist.gov/vuln/detail/CVE-2026-9547) | curl, libcurl | 4 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 curl 到修复版本 8.21.0-r0<br>升级 libcurl 到修复版本 8.21.0-r0 |
| [GHSA-hrxh-6v49-42gf](https://github.com/advisories/GHSA-hrxh-6v49-42gf) | google.golang.org/grpc | 7 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 google.golang.org/grpc 到修复版本 1.82.1 |
| [GHSA-m425-mq94-257g](https://github.com/advisories/GHSA-m425-mq94-257g) | google.golang.org/grpc | 1 | 组件对恶意输入或边界条件处理不当，可能破坏机密性、完整性或可用性；具体触发条件见漏洞链接。 | 升级 google.golang.org/grpc 到修复版本 1.56.3, 1.57.1, 1.58.3 |


## 7. 推荐的镜像改造模板

### 7.1 Debian / Ubuntu 类镜像

```dockerfile
# 示例：换成业务已验证、仍受支持的明确版本，不使用过期发行版或漂移的 latest
FROM debian:13-slim

RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends <仅业务必需的软件包> \
    && rm -rf /var/lib/apt/lists/*
```

若当前镜像仍为 Debian 9，不建议只添加归档源继续“原地修补”；应升级基础镜像并验证 libc、OpenSSL、OpenLDAP、Perl、SQLite 等兼容性。

### 7.2 Alpine 类镜像

```dockerfile
FROM alpine:<仍受支持的明确版本>

RUN apk upgrade --no-cache \
    && apk add --no-cache <仅业务必需的软件包>
```

升级后重点确认 `apk-tools`、BusyBox、OpenSSL、OpenSSH、curl、zlib、pcre2 等已达到报告中的修复版本。

### 7.3 Go 应用

```dockerfile
FROM golang:1.27.1 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN go get <报告列出的模块>@<修复版本> \
    && go mod tidy \
    && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app ./cmd/app

FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/app /app
USER nonroot:nonroot
ENTRYPOINT ["/app"]
```

实际升级时应使用项目自身支持的 Go 版本和模块兼容范围。Go 官方支持策略是：一个大版本发布后，直到后续两个大版本出现；因此长期停留在旧工具链不会继续获得关键安全修复。

## 8. 验收清单

- [ ] 29 个严重漏洞编号全部消除，或有经过审批且有到期时间的例外记录
- [ ] 264 个高危漏洞编号逐项确认：已修复 / 不可达且已缓解 / 暂无补丁且已更换基础镜像或隔离
- [ ] 所有 Go 二进制用受支持工具链重新编译，并更新 `x/crypto`、`x/net`、gRPC 等模块
- [ ] 旧 Debian 9 / 过期 Alpine 镜像完成迁移
- [ ] `privileged`、`hostNetwork`、`hostPID` 和高风险 `hostPath` 清零（确需保留的单独审批）
- [ ] 业务回归、启动探针、健康检查和关键链路测试通过
- [ ] 重新扫描后严重为 0，高危数量符合整改目标，且扫描时间已更新

## 9. 数据解释与参考

- Trivy 对操作系统包优先采用发行版厂商安全公告，因此报告中的等级和修复版本可能与 NVD 的通用评分不同；应优先按镜像实际发行版的修复版本处理。
- “等待上游修复版本”表示当前识别到的发行版/包渠道尚无可用补丁，不表示风险可以忽略。
- 每个 CVE/GHSA 编号在表中链接到 NVD 或 GitHub Security Advisory，便于复核具体触发条件。

参考资料：

- [Trivy 漏洞扫描与严重等级选择](https://trivy.dev/docs/latest/guide/scanner/vulnerability/)
- [Trivy Operator VulnerabilityReport 字段说明](https://aquasecurity.github.io/trivy-operator/v0.18.3/docs/crds/vulnerability-report/)
- [Debian 版本生命周期](https://www.debian.org/releases/)
- [Debian 9 Stretch 发布与支持状态](https://www.debian.org/releases/stretch/)
- [Go 发布与支持策略](https://go.dev/doc/devel/release)

---

报告生成时间：2026-09-07（Asia/Shanghai）。本报告基于当次扫描快照，软件包和漏洞数据库更新后结果可能变化。
