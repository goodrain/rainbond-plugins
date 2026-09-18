# rainbond-copilot — Developer Guide

## 项目别名

本项目（`rainbond-copilot`）在团队内部和用户对话里通常被叫做 **rainagent**。两者指同一个东西，回复时如果用户说"rainagent"，按本项目处理即可。

## RainSkills 双 Profile 关系

`rainskills` 是 Skill 内容的单一 source of truth，但 CLI 和 rainbond-agent 是两个严格隔离的运行 Profile：

1. **CLI Profile**：使用 RainSkills API `/console/mcp/rainskills/api/query`，可使用本地工作区；不得切换到 Agent MCP。
2. **Agent embedded Profile**：只使用会话提供的 `rainbond_*` MCP Tool（服务端连接 `/console/mcp/query`），不得运行本机 CLI/API bridge。

构建或下载来源变化只影响 Skill 文本，不能改变平台传输。认证、网络或业务错误时也禁止 API/MCP 互相 fallback。

```
rainskills main
  ├─ channels/{canary,stable}.json
  │    └─ profile=cli, transport=api
  └─ profiles/embedded/channels/{canary,stable}.json
       └─ profile=embedded, transport=mcp
            ↓
       rainbond-agent → /tmp/rainagent-skills/embedded/<sha>/
            ↓ CDN/cache 失败
       skills-src/rainbond/（同一 embedded builder 生成）
```

embedded 产物包含 `rainskills-profile.json`。Agent 在正式使用前会校验 `profile=embedded`、`platform_transport=mcp`、`source_revision` 和必需 Skill；旧 CLI 缓存或内容不完整的产物不会被加载。

### 发布与更新流程

1. 在 rainskills 修改并提交 Skill；工作区必须干净。
2. push main 后 CI 发布 CLI/embedded 两套 canary 清单和 tarball。
3. Agent 测试环境使用 `RAINBOND_SKILLS_SOURCE=cdn`、`RAINBOND_SKILLS_CHANNEL=canary`，重启或调用 admin reload 后加载 embedded canary。
4. 验证通过后推送 `stable-*` tag，CI 更新两套 stable 清单。
5. stable 发布后刷新 Agent vendor fallback：

```bash
cd /path/to/rainbond-agent
RAINBOND_SKILLS_UPSTREAM=/path/to/clean/rainskills npm run skills:sync
git diff --stat skills-src/rainbond/
```

同步命令不接受单个 Skill 参数。它会调用上游 `build-skill-profile.mjs --profile embedded`，验证 revision/MCP 契约和禁止的 CLI marker，成功后一次性替换完整 vendor；失败时保留旧 vendor。`scripts/sync-skills.sh` 只是该命令的兼容入口。

### 关键约束

- 不直接编辑 `skills-src/rainbond/`；它是生成物。
- 不从 CLI tarball、`channels/*.json` 或本地 CLI 安装目录同步 Agent vendor。
- 上游有未提交或未跟踪文件时同步会失败，避免 `source_revision` 与实际内容不一致。
- `RAINBOND_SKILLS_VERSION` 是严格 pin：只接受该 revision 的 CDN 或精确 embedded 缓存，不回退到其他 LATEST/vendor。
- server 启动后 Skill 列表固化；切版使用 `POST /admin/skills/reload`（已配置 token 时）或滚动重启。

## 技术架构速查

- **Skill 加载**：`src/server/skills/skill-registry.ts` → `initializeSkillRegistry()`，server 启动时执行一次
- **Skill 路由**：`src/server/skills/skill-router.ts`，LLM 根据 skill frontmatter `description` 选择
- **叙述注入**：`src/server/runtime/server-system-prompt.ts:39`，只有被选中的 skill 的 `narrativeBody` 会注入 system prompt
