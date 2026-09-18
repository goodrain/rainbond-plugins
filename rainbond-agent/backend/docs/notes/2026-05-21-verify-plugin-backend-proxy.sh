#!/usr/bin/env bash
#
# 验证: copilot 走 RBDPlugin 后端代理链路 (console -> region -> 集群内 service)
# 对应改造计划: docs/plans/2026-05-21-copilot-plugin-backend-proxy-plan.md
#
# 前提:
#   1. rainbond / rainbond-console / rainbond-ui 三处改动已构建镜像并部署
#   2. RBDPlugin 已设置 backend_service, 指向 copilot Node API:
#        kubectl edit rbdplugin <plugin-name>
#        spec.backend_service: rainbondcopilot.default.svc.cluster.local:8787
#      (注意: rbd-plugins/rainbond-copilot 是静态前端 nginx, 不是 API;
#       API 在 default/rainbond-copilot-dev-rainbondcopilot)
#
# 用法:
#   export COPILOT_JWT='<控制台 JWT>'      # 必填; 不要把 token 写进文件
#   bash docs/notes/2026-05-21-verify-plugin-backend-proxy.sh
#
# 可选环境变量覆盖:
#   COPILOT_BASE         默认 http://14.103.233.199:7070  (IP:端口形式本身就是私有化场景)
#   COPILOT_REGION       默认 rainbond
#   COPILOT_PLUGIN       默认 rainbond-copilot
#   COPILOT_TEAM         默认 s7uzrbcj
#   COPILOT_API_PATH     默认 /api/v1/copilot/sessions   (普通非流式接口, 验打通性)
#   COPILOT_BODY         默认见下 (sessions 创建会话的 context 体)
#   COPILOT_STREAM_PATH  设置后启用流式测试 (指向某个 SSE 接口)
#   COPILOT_STREAM_BODY  流式测试的请求体
#
set -o pipefail

BASE="${COPILOT_BASE:-http://14.103.233.199:7070}"
REGION="${COPILOT_REGION:-rainbond}"
PLUGIN="${COPILOT_PLUGIN:-rainbond-copilot}"
TEAM="${COPILOT_TEAM:-s7uzrbcj}"
API_PATH="${COPILOT_API_PATH:-/api/v1/copilot/sessions}"

if [ -z "${COPILOT_JWT:-}" ]; then
  echo "请先 export COPILOT_JWT='<控制台 JWT>' (不要把 token 写进文件)" >&2
  exit 2
fi
JWT="$COPILOT_JWT"

DEFAULT_BODY='{"context":{"view":"team","enterprise_id":"8948f3fcf66e0cd91bf1045e8ca4a965","team_name":"s7uzrbcj","region_name":"rainbond","app_id":"249","app_name":"249","component_id":"f81e861026f448efa32ddebae020b7c8","component_source":"","page":"/team/s7uzrbcj/region/rainbond/apps/249/asset","resource":{"type":"component","id":"f81e861026f448efa32ddebae020b7c8","name":"f81e861026f448efa32ddebae020b7c8"}}}'
BODY="${COPILOT_BODY:-$DEFAULT_BODY}"

# 旧网关路径 (基线对照) vs 新代理路径 (本次改造目标)
OLD_URL="${BASE}${API_PATH}"
NEW_URL="${BASE}/console/regions/${REGION}/backend/plugins/${PLUGIN}${API_PATH}"
COOKIE="token=${JWT}; region_name=${REGION}; team_name=${TEAM}; language=zh-CN"

PASS=0
FAIL=0
RC=""
RT=""
RBODY=""

green()  { printf '\033[32m%s\033[0m\n' "$*"; }
red()    { printf '\033[31m%s\033[0m\n' "$*"; }
yellow() { printf '\033[33m%s\033[0m\n' "$*"; }
hr()     { echo "------------------------------------------------------------"; }

# do_req METHOD URL AUTH(yes|no) -> 设置全局 RC(http码) RT(耗时秒) RBODY(响应体)
do_req() {
  local method="$1" url="$2" auth="$3"
  local tmp out
  tmp="$(mktemp)"
  local args=(-sS -k -X "$method" "$url"
              -H 'Accept: application/json'
              -H 'Content-Type: application/json; charset=utf-8'
              --data-raw "$BODY"
              -o "$tmp" -w '%{http_code} %{time_total}')
  if [ "$auth" = yes ]; then
    args+=(-H "Authorization: GRJWT ${JWT}" -b "$COOKIE")
  fi
  out="$(curl "${args[@]}" 2>/dev/null)"
  if [ -z "$out" ]; then out="000 0"; fi
  RC="${out%% *}"
  RT="${out##* }"
  RBODY="$(cat "$tmp" 2>/dev/null)"
  rm -f "$tmp"
}

echo
echo "目标: $BASE   region=$REGION   plugin=$PLUGIN"
echo "(BASE 是 IP:端口形式 -> 这同时就是私有化部署场景的验证)"

# === Test A | 旧网关路径基线 ===
hr
echo "Test A | 旧网关路径基线 (确认 copilot api 本身可用)"
echo "  POST $OLD_URL"
do_req POST "$OLD_URL" yes
echo "  -> HTTP $RC | ${RT}s"
if [ "${RC:0:1}" = "2" ]; then
  green "  PASS"
else
  yellow "  WARN | 旧路径未通 (HTTP $RC) -- 若网关规则已删属正常; 否则 copilot api 可能下线/异常"
fi
echo "  resp: $(printf '%s' "$RBODY" | head -c 240)"

# === Test B | 新代理路径 (核心验证) ===
hr
echo "Test B | 新代理路径 (核心: console -> region -> copilot api)"
echo "  POST $NEW_URL"
do_req POST "$NEW_URL" yes
echo "  -> HTTP $RC | ${RT}s"
if [ "${RC:0:1}" = "2" ]; then
  green "  PASS | 代理链路打通"
  PASS=$((PASS+1))
else
  red "  FAIL | HTTP $RC"
  FAIL=$((FAIL+1))
  case "$RC" in
    000) echo "    -> 连不上 $BASE, 检查地址 / 网络" ;;
    401|403) echo "    -> console 鉴权失败, 检查 COPILOT_JWT 是否有效" ;;
    404) echo "    -> 路由未命中: console 新代码可能未部署, 或 RBDPlugin '$PLUGIN' 不存在" ;;
    500|502|503|504)
      if printf '%s' "$RBODY" | grep -qi 'backend_service'; then
        echo "    -> RBDPlugin '$PLUGIN' 没设 backend_service, 执行:"
        echo "       kubectl edit rbdplugin $PLUGIN"
        echo "       # spec 下加: backend_service: rainbondcopilot.default.svc.cluster.local:8787"
      else
        echo "    -> 上游错误, 查 region 与 copilot api 日志"
      fi ;;
  esac
fi
echo "  resp: $(printf '%s' "$RBODY" | head -c 240)"

# === Test C | 鉴权门 ===
hr
echo "Test C | 鉴权门 (不带 JWT, 应被 console JWTAuthApiView 拒绝)"
do_req POST "$NEW_URL" no
echo "  -> HTTP $RC"
if [ "$RC" = "401" ] || [ "$RC" = "403" ]; then
  green "  PASS | 未鉴权被拒"
  PASS=$((PASS+1))
else
  red "  FAIL | 期望 401/403, 实际 $RC -- 代理链路可能绕过了 console 鉴权"
  FAIL=$((FAIL+1))
fi

# === Test D | 流式 / 长响应 (可选) ===
hr
if [ -n "${COPILOT_STREAM_PATH:-}" ]; then
  SURL="${BASE}/console/regions/${REGION}/backend/plugins/${PLUGIN}${COPILOT_STREAM_PATH}"
  echo "Test D | 流式 / 长响应 (curl -N, 逐行带相对时间戳)"
  echo "  POST $SURL"
  echo "  观察点: 1) 行随时间陆续出现, 不是最后一次性涌出"
  echo "          2) 响应 >20s 不被掐断 (旧 proxy 在 20s 掐, region 在 5s 掐)"
  echo "          3) 中文不乱码"
  hr
  start="$(date +%s)"
  curl -sS -k -N -X POST "$SURL" \
    -H 'Accept: text/event-stream' \
    -H 'Content-Type: application/json; charset=utf-8' \
    -H "Authorization: GRJWT ${JWT}" -b "$COOKIE" \
    --data-raw "${COPILOT_STREAM_BODY:-$BODY}" \
  | while IFS= read -r line; do
      printf '  [+%3ss] %s\n' "$(( $(date +%s) - start ))" "$line"
    done
  echo "  -- 流结束, 总耗时 $(( $(date +%s) - start ))s"
  echo "  (需人工判断上述三个观察点; 本测试不计入 PASS/FAIL)"
else
  echo "Test D | 流式测试 (跳过)"
  echo "  设 COPILOT_STREAM_PATH 启用, 指向某个 SSE 接口, 例如:"
  echo "    export COPILOT_STREAM_PATH='/api/v1/copilot/sessions/<id>/messages'"
  echo "    export COPILOT_STREAM_BODY='{\"message\":\"你好\"}'"
fi

# === 汇总 ===
hr
echo "结果: PASS=$PASS  FAIL=$FAIL"
if [ "$FAIL" -eq 0 ]; then
  green "全部通过 -- 代理链路 OK. 流式(Test D)请按观察点人工确认后, 再删手工网关规则."
else
  red "有失败项, 按上面提示排查后重跑."
fi
exit "$FAIL"
