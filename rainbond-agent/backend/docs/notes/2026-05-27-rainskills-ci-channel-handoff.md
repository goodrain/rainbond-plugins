# Rainskills CI — Channel Promotion Handoff

> 任务包：把 `~/code/rainskills/.github/workflows/release.yml` 改造成支持 `canary` 和 `stable-*` tag 双通道发布 + 自动通知 rainbond-copilot 做 vendor sync。完整设计见 [`docs/plans/2026-05-26-skill-cdn-channel-distribution-plan.md`](../plans/2026-05-26-skill-cdn-channel-distribution-plan.md)。

## 1. 在哪改

**仅改一个文件：** `~/code/rainskills/.github/workflows/release.yml`

> ⚠️ 这是 rainskills public-only 文件（参见 `rainbond-skills/CLAUDE.md §2.3`），**不要去 rainbond-skills 内部仓改**——内部仓压根没这个 yaml。

## 2. 背景（给 agent 看的上下文）

- `rainskills` 是 `rainbond-skills`（私有）的公开镜像，CI 把 git tree 打 tarball 推到火山 TOS，CDN 域名 `https://get.rainbond.com`
- 现状：每次 push to `main` → 自动出 `rainskills-<sha>.tar.gz` + `rainskills-latest.tar.gz`，没有 channel 概念
- 目标：rainagent (rainbond-copilot) 默认订阅 `stable` channel，测试环境订阅 `canary`，promote 通过打 `stable-YYYYMMDD-N` tag 完成，CI 自动改 channel 指针文件 + 通知 rainbond-copilot 仓库的维护者做 vendor sync

## 3. 目标 yaml 全文

直接整文件替换。改动点用 `# ★` 标注。

```yaml
name: Release to TOS

on:
  push:
    branches: [main]
    tags: ['stable-*']    # ★ 新增：监听 stable-YYYYMMDD-N 这类 tag
  workflow_dispatch:

jobs:
  # ─────────────────────────────────────────────────────────────
  # Job 1: main push → 出 tarball + canary.json
  # ─────────────────────────────────────────────────────────────
  release:
    if: github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'   # ★ 只在 main / 手动触发时跑
    runs-on: ubuntu-latest
    steps:
      - name: Check out repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 1

      - name: Resolve commit metadata
        id: meta
        run: |
          SHA="$(git rev-parse --short HEAD)"
          echo "sha=${SHA}" >> "$GITHUB_OUTPUT"

      - name: Pack release tarball
        run: |
          SHA="${{ steps.meta.outputs.sha }}"
          git archive --format=tar.gz --prefix=rainskills/ -o rainskills-latest.tar.gz HEAD
          cp rainskills-latest.tar.gz "rainskills-${SHA}.tar.gz"
          ls -lh rainskills-*.tar.gz

      - name: Build canary channel manifest    # ★ 新增
        run: |
          SHA="${{ steps.meta.outputs.sha }}"
          cat > canary.json <<EOF
          {
            "sha": "${SHA}",
            "promoted_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
            "tarball_url": "https://get.rainbond.com/rainskills/rainskills-${SHA}.tar.gz",
            "manifest_version": 1
          }
          EOF
          cat canary.json

      - name: Install tosutil
        env:
          TOSUTIL_VERSION: v4.1.2
        run: |
          curl -fsSL "https://github.com/volcengine/tosutil/releases/download/${TOSUTIL_VERSION}/tosutil-linux-amd64.zip" \
            -o /tmp/tosutil.zip
          unzip -q /tmp/tosutil.zip -d /tmp/tosutil-pkg
          TOSUTIL_BIN="$(find /tmp/tosutil-pkg -type f -name tosutil | head -1)"
          if [[ -z "$TOSUTIL_BIN" ]]; then
            echo "tosutil binary not found in release zip; contents were:" >&2
            ls -laR /tmp/tosutil-pkg >&2
            exit 1
          fi
          chmod +x "$TOSUTIL_BIN"
          cp "$TOSUTIL_BIN" /tmp/tosutil
          /tmp/tosutil version || true

      - name: Upload to TOS
        env:
          TOS_ENDPOINT: ${{ secrets.TOS_ENDPOINT }}
          TOS_REGION: ${{ secrets.TOS_REGION }}
          TOS_BUCKET: ${{ secrets.TOS_BUCKET }}
          TOS_ACCESS_KEY_ID: ${{ secrets.TOS_ACCESS_KEY_ID }}
          TOS_ACCESS_KEY_SECRET: ${{ secrets.TOS_ACCESS_KEY_SECRET }}
          TOS_PREFIX: ${{ secrets.TOS_PREFIX }}
        run: |
          SHA="${{ steps.meta.outputs.sha }}"
          for v in TOS_ENDPOINT TOS_REGION TOS_BUCKET TOS_ACCESS_KEY_ID TOS_ACCESS_KEY_SECRET; do
            if [[ -z "${!v}" ]]; then
              echo "error: secret $v is not configured on this repo" >&2
              exit 1
            fi
          done
          PREFIX="${TOS_PREFIX:-rainskills}"
          PREFIX="${PREFIX%/}/"
          TOSUTIL_OPTS=(
            "-e=${TOS_ENDPOINT}"
            "-re=${TOS_REGION}"
            "-i=${TOS_ACCESS_KEY_ID}"
            "-k=${TOS_ACCESS_KEY_SECRET}"
          )

          /tmp/tosutil cp install.sh                 "tos://${TOS_BUCKET}/${PREFIX}install.sh"                 "${TOSUTIL_OPTS[@]}"
          /tmp/tosutil cp rainskills-latest.tar.gz   "tos://${TOS_BUCKET}/${PREFIX}rainskills-latest.tar.gz"   "${TOSUTIL_OPTS[@]}"
          /tmp/tosutil cp "rainskills-${SHA}.tar.gz" "tos://${TOS_BUCKET}/${PREFIX}rainskills-${SHA}.tar.gz"   "${TOSUTIL_OPTS[@]}"
          /tmp/tosutil cp canary.json                "tos://${TOS_BUCKET}/${PREFIX}channels/canary.json"       "${TOSUTIL_OPTS[@]}"   # ★ 新增

      - name: Summary
        run: |
          SHA="${{ steps.meta.outputs.sha }}"
          PREFIX="${{ secrets.TOS_PREFIX }}"
          PREFIX="${PREFIX:-rainskills}"
          PREFIX="${PREFIX%/}/"
          BUCKET="${{ secrets.TOS_BUCKET }}"
          {
            echo "Released commit ${SHA}"
            echo ""
            echo "TOS objects updated under \`tos://${BUCKET}/${PREFIX}\`:"
            echo "- install.sh"
            echo "- rainskills-latest.tar.gz"
            echo "- rainskills-${SHA}.tar.gz"
            echo "- channels/canary.json → sha=${SHA}"
          } >> "$GITHUB_STEP_SUMMARY"

  # ─────────────────────────────────────────────────────────────
  # Job 2: stable-* tag → 只改 stable.json + 通知 vendor sync
  # ─────────────────────────────────────────────────────────────
  promote_stable:    # ★ 新增 job
    if: startsWith(github.ref, 'refs/tags/stable-')
    runs-on: ubuntu-latest
    steps:
      - name: Check out repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 1

      - name: Resolve tagged commit metadata
        id: meta
        run: |
          SHA="$(git rev-parse --short HEAD)"
          TAG="${GITHUB_REF#refs/tags/}"
          TARBALL_URL="https://get.rainbond.com/rainskills/rainskills-${SHA}.tar.gz"
          echo "sha=${SHA}"           >> "$GITHUB_OUTPUT"
          echo "tag=${TAG}"           >> "$GITHUB_OUTPUT"
          echo "tarball=${TARBALL_URL}" >> "$GITHUB_OUTPUT"

      - name: Validate tagged commit has a tarball on CDN
        run: |
          URL="${{ steps.meta.outputs.tarball }}"
          echo "Checking $URL ..."
          if ! curl -fsSI "$URL" >/dev/null; then
            echo "ERROR: tarball not found at $URL" >&2
            echo "Did you push the commit to main first? promote_stable cannot run on a commit that hasn't been released." >&2
            exit 1
          fi

      - name: Build stable channel manifest
        run: |
          SHA="${{ steps.meta.outputs.sha }}"
          TAG="${{ steps.meta.outputs.tag }}"
          TARBALL="${{ steps.meta.outputs.tarball }}"
          cat > stable.json <<EOF
          {
            "sha": "${SHA}",
            "tag": "${TAG}",
            "promoted_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
            "tarball_url": "${TARBALL}",
            "manifest_version": 1
          }
          EOF
          cat stable.json

      - name: Install tosutil
        env:
          TOSUTIL_VERSION: v4.1.2
        run: |
          curl -fsSL "https://github.com/volcengine/tosutil/releases/download/${TOSUTIL_VERSION}/tosutil-linux-amd64.zip" \
            -o /tmp/tosutil.zip
          unzip -q /tmp/tosutil.zip -d /tmp/tosutil-pkg
          TOSUTIL_BIN="$(find /tmp/tosutil-pkg -type f -name tosutil | head -1)"
          chmod +x "$TOSUTIL_BIN"
          cp "$TOSUTIL_BIN" /tmp/tosutil

      - name: Upload stable.json to TOS
        env:
          TOS_ENDPOINT: ${{ secrets.TOS_ENDPOINT }}
          TOS_REGION: ${{ secrets.TOS_REGION }}
          TOS_BUCKET: ${{ secrets.TOS_BUCKET }}
          TOS_ACCESS_KEY_ID: ${{ secrets.TOS_ACCESS_KEY_ID }}
          TOS_ACCESS_KEY_SECRET: ${{ secrets.TOS_ACCESS_KEY_SECRET }}
          TOS_PREFIX: ${{ secrets.TOS_PREFIX }}
        run: |
          PREFIX="${TOS_PREFIX:-rainskills}"
          PREFIX="${PREFIX%/}/"
          /tmp/tosutil cp stable.json \
            "tos://${TOS_BUCKET}/${PREFIX}channels/stable.json" \
            "-e=${TOS_ENDPOINT}" "-re=${TOS_REGION}" \
            "-i=${TOS_ACCESS_KEY_ID}" "-k=${TOS_ACCESS_KEY_SECRET}"

      - name: Notify rainbond-copilot for vendor sync
        if: success()
        env:
          GITLAB_TOKEN: ${{ secrets.GITLAB_TOKEN }}
        run: |
          if [[ -z "$GITLAB_TOKEN" ]]; then
            echo "WARNING: GITLAB_TOKEN not set; skipping vendor sync notification." >&2
            echo "Configure secrets.GITLAB_TOKEN with api scope on goodrain/rainbond-agent." >&2
            exit 0
          fi
          SHA="${{ steps.meta.outputs.sha }}"
          TAG="${{ steps.meta.outputs.tag }}"
          TARBALL="${{ steps.meta.outputs.tarball }}"
          PROJECT_PATH="goodrain%2Frainbond-agent"
          TITLE="[vendor sync] stable promoted to ${SHA} (${TAG})"
          DESCRIPTION=$(cat <<EOF
          rainskills 已 promote 到稳定版，请按 SOP §11 执行 vendor 同步。

          - **tag**: \`${TAG}\`
          - **sha**: \`${SHA}\`
          - **tarball**: ${TARBALL}
          - **stable.json**: https://get.rainbond.com/rainskills/channels/stable.json

          ## Vendor sync 步骤

          \`\`\`bash
          cd ~/code/rainbond-copilot
          git pull origin main
          git checkout -b chore/sync-skills-${SHA}

          bash scripts/sync-skills.sh rainbond-app-assistant rainbond-fullstack-bootstrap
          npm run skills:sync -- rainbond-fullstack-troubleshooter
          npm run skills:sync -- rainbond-delivery-verifier
          npm run skills:sync -- rainbond-template-installer
          npm run skills:sync -- rainbond-app-version-assistant
          npm run skills:sync -- rainbond-project-init

          git diff --stat skills-src/rainbond/
          git add skills-src/rainbond/
          git commit -m "chore(skills): sync vendor to ${SHA} (tag: ${TAG})"
          git push origin chore/sync-skills-${SHA}
          # Open MR -> main, merge, then close this issue
          \`\`\`

          完整 SOP: docs/plans/2026-05-26-skill-cdn-channel-distribution-plan.md §十一
          EOF
          )
          # GitLab issues API expects JSON body
          jq -n \
            --arg title "$TITLE" \
            --arg description "$DESCRIPTION" \
            --arg labels "skills-sync" \
            '{title: $title, description: $description, labels: $labels}' \
            > /tmp/issue.json
          HTTP_CODE=$(curl -sS -o /tmp/issue-response.json -w "%{http_code}" \
            -X POST \
            -H "PRIVATE-TOKEN: ${GITLAB_TOKEN}" \
            -H "Content-Type: application/json" \
            --data @/tmp/issue.json \
            "https://git.goodrain.com/api/v4/projects/${PROJECT_PATH}/issues")
          if [[ "$HTTP_CODE" != "201" ]]; then
            echo "ERROR: GitLab issue creation failed (HTTP $HTTP_CODE):" >&2
            cat /tmp/issue-response.json >&2
            exit 1
          fi
          ISSUE_URL=$(jq -r '.web_url' /tmp/issue-response.json)
          echo "Created vendor-sync issue: $ISSUE_URL"
          echo "vendor_sync_issue=$ISSUE_URL" >> "$GITHUB_STEP_SUMMARY"

      - name: Summary
        run: |
          {
            echo "Promoted to stable: ${{ steps.meta.outputs.tag }}"
            echo "- sha: ${{ steps.meta.outputs.sha }}"
            echo "- stable.json updated"
            echo "- rainbond-copilot vendor sync issue opened"
          } >> "$GITHUB_STEP_SUMMARY"
```

## 4. 需要在 rainskills public 仓加的 GitHub Secret

进 GitHub → Settings → Secrets and variables → Actions → New repository secret：

| Secret | 值 | 备注 |
|---|---|---|
| `GITLAB_TOKEN` | 在 goodrain GitLab 生成 PAT | **Scope: `api`**，限定到 `goodrain/rainbond-agent` 项目；issue 写入权限。这个 token 不要复用别处，泄漏立即 revoke |

> TOS_* 的 5 个 secret 已经存在，不用动。

## 5. CDN TTL 配置（yaml 之外，火山 TOS 控制台）

CDN 上 `channels/*.json` 需要短 TTL（60s）才能让 promote 快速生效。两种做法选一：

- **方案 A（推荐）**：火山 CDN 控制台 → 缓存配置 → 加规则 `*/channels/*.json` → TTL 60s
- 方案 B：在 yaml 末尾加 step 调火山 CDN refresh API 刷 `https://get.rainbond.com/rainskills/channels/stable.json` 和 `canary.json`（要再加一个 secret 存 CDN access key）

短期 A 够用；如果发现 promote 后客户端拿到旧 sha，再上 B。

## 6. 验证 checklist

按顺序做，每一步都要看见预期的输出再下一步：

### 6.1 改 yaml + push（只触发 release job）

```bash
cd ~/code/rainskills
git pull origin main
# 替换 .github/workflows/release.yml 为本文档 §3 的内容
git add .github/workflows/release.yml
git commit -m "ci: add canary/stable channel manifests + vendor sync notify"
git push origin main
```

期望：GitHub Actions 跑了 `release` job（不跑 promote_stable），CDN 上多出：
```
https://get.rainbond.com/rainskills/channels/canary.json
```
内容包含本次 commit 的短 sha。

```bash
curl -fsSL https://get.rainbond.com/rainskills/channels/canary.json | jq .
```

### 6.2 打测试 tag（触发 promote_stable + 通知）

```bash
# 用当前 main HEAD 作为测试 promote 目标
git tag stable-$(date +%Y%m%d)-test1 HEAD
git push origin stable-$(date +%Y%m%d)-test1
```

期望：
1. GitHub Actions 跑 `promote_stable` job 成功
2. CDN 上多出 `channels/stable.json`：
   ```bash
   curl -fsSL https://get.rainbond.com/rainskills/channels/stable.json | jq .
   ```
3. GitLab 上 `goodrain/rainbond-agent` 仓库收到一个新 issue，title 含 `[vendor sync] stable promoted to ...`

### 6.3 清理测试 tag（避免污染 stable 历史）

```bash
git push origin --delete stable-$(date +%Y%m%d)-test1
git tag -d stable-$(date +%Y%m%d)-test1
# GitLab 上把测试 issue 关掉
```

测试 tag 留着也可以，反正不影响——`stable.json` 是后写的覆盖前写的，最后哪个 tag 在 stable.json 里就跟哪个走。

## 7. 出错时怎么办

| 症状 | 排查 |
|------|------|
| `release` job fail：tosutil 报权限 | 检查 5 个 TOS_* secret 还在 |
| `promote_stable` validate step fail | 说明 tag 指向的 commit 还没被 release 过；先 push 到 main 等 release job 跑完，再打 tag |
| `promote_stable` 通知 step fail：GITLAB_TOKEN 缺失 | 加 secret；通知失败不影响 stable.json 本身已经更新，运维直接手动 sync 即可 |
| 通知 step fail：HTTP 401/403 | PAT scope 不够，重新生成时勾 `api` |
| 通知 step fail：HTTP 404 | `PROJECT_PATH` 不对；项目实际路径可能是 `goodrain/rainbond-copilot` 而非 `rainbond-agent`，去 GitLab 看 URL 确认（remote URL: `https://git.goodrain.com/goodrain/rainbond-agent.git`，所以 path 是 `goodrain/rainbond-agent`，已 URL-encode 为 `goodrain%2Frainbond-agent`）|
| stable.json 更新了但客户端没感知 | CDN 缓存还在 TTL 内，等 60 秒或手动 refresh |

## 8. 完成后回到 rainbond-copilot 这边做什么

CI 改完上线后，rainbond-copilot 这边没有代码改动需要跟进。**唯一动作**：

- 把测试环境的 rainagent 配 `RAINBOND_SKILLS_SOURCE=cdn` + `RAINBOND_SKILLS_CHANNEL=canary`，重启，看启动日志的 `[skills] loaded sha=...` 是不是匹配 `channels/canary.json` 里的 sha
- 跑通后再给生产 rainagent 配 `SOURCE=cdn CHANNEL=stable`
- 灰度顺序见 plan §六

## 9. 这份文档放在哪

本文档放在 rainbond-copilot 的 `docs/notes/` 下，作为一次性 handoff。CI 改造完毕后这份文档就过期了——它的价值是 "告诉 rainskills 这边怎么改"，不是常驻 SOP。常驻 SOP 在 [`docs/plans/2026-05-26-skill-cdn-channel-distribution-plan.md`](../plans/2026-05-26-skill-cdn-channel-distribution-plan.md) §十一。
