#!/bin/bash

# 定时触发器测试脚本

set -e

API_BASE_URL="${API_BASE_URL:-http://localhost:8080}"

echo "=== 定时触发器测试 ==="
echo "API Base URL: $API_BASE_URL"
echo ""

# 颜色定义
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# 1. 创建一个带定时触发器的画板（每分钟执行一次，用于测试）
echo -e "${YELLOW}步骤 1: 创建带定时触发器的画板${NC}"
echo "定时规则: 每分钟执行一次（用于快速测试）"
echo ""

CANVAS_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "定时测试画板",
    "description": "每分钟自动执行一次（测试用）",
    "stages": [
      {
        "name": "测试阶段",
        "taskLayout": "sequential",
        "tasks": [
          {
            "type": "shell",
            "name": "打印时间",
            "config": {
              "command": "echo [$(date)] 定时任务已触发"
            }
          }
        ]
      }
    ],
    "triggers": [
      {
        "type": "schedule",
        "name": "每分钟执行",
        "enabled": true,
        "config": {
          "cron": "0 * * * * *"
        }
      }
    ]
  }')

CANVAS_UUID=$(echo "$CANVAS_RESPONSE" | grep -o '"uuid":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -z "$CANVAS_UUID" ]; then
    echo -e "${RED}✗ 创建画板失败${NC}"
    echo "$CANVAS_RESPONSE"
    exit 1
fi

echo -e "${GREEN}✓ 画板创建成功${NC}"
echo "  UUID: $CANVAS_UUID"
echo ""

# 2. 查询调度器状态
echo -e "${YELLOW}步骤 2: 查询调度器状态${NC}"
sleep 2  # 等待调度器加载

SCHEDULER_STATUS=$(curl -s "$API_BASE_URL/api/v1/scheduler/status")

echo "调度器状态:"
echo "$SCHEDULER_STATUS" | python3 -m json.tool 2>/dev/null || echo "$SCHEDULER_STATUS"
echo ""

RUNNING=$(echo "$SCHEDULER_STATUS" | grep -o '"running":[^,]*' | cut -d: -f2)
SCHEDULE_COUNT=$(echo "$SCHEDULER_STATUS" | grep -o '"schedule_count":[0-9]*' | cut -d: -f2)

if [ "$RUNNING" = "true" ]; then
    echo -e "${GREEN}✓ 调度器正在运行${NC}"
    echo "  定时任务数量: $SCHEDULE_COUNT"
else
    echo -e "${RED}✗ 调度器未运行${NC}"
fi
echo ""

# 3. 创建另一个定时触发器（每天凌晨2点）
echo -e "${YELLOW}步骤 3: 创建每日定时任务画板${NC}"

DAILY_CANVAS=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "每日构建任务",
    "description": "每天凌晨2点自动构建",
    "stages": [
      {
        "name": "构建阶段",
        "taskLayout": "sequential",
        "tasks": [
          {
            "type": "shell",
            "name": "执行构建",
            "config": {
              "command": "echo Building application..."
            }
          }
        ]
      }
    ],
    "triggers": [
      {
        "type": "schedule",
        "name": "每日凌晨2点",
        "enabled": true,
        "config": {
          "cron": "0 0 2 * * *"
        }
      }
    ]
  }')

DAILY_UUID=$(echo "$DAILY_CANVAS" | grep -o '"uuid":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -z "$DAILY_UUID" ]; then
    echo -e "${RED}✗ 创建每日任务画板失败${NC}"
    echo "$DAILY_CANVAS"
else
    echo -e "${GREEN}✓ 每日任务画板创建成功${NC}"
    echo "  UUID: $DAILY_UUID"
fi
echo ""

# 4. 等待第一次定时触发
echo -e "${YELLOW}步骤 4: 等待定时触发（最多等待70秒）${NC}"
echo "提示: 第一个画板配置为每分钟执行一次"
echo "正在等待下一个整分钟..."
echo ""

# 计算到下一个整分钟的秒数
CURRENT_SECOND=$(date +%S)
WAIT_SECONDS=$((60 - CURRENT_SECOND + 5))

echo "等待 $WAIT_SECONDS 秒后检查执行记录..."
sleep $WAIT_SECONDS

# 5. 检查执行记录
echo -e "${YELLOW}步骤 5: 检查执行记录${NC}"

EXECUTIONS=$(curl -s "$API_BASE_URL/api/v1/workflows/templates/$CANVAS_UUID/executions?page=1&pageSize=5")

echo "执行记录:"
echo "$EXECUTIONS" | python3 -m json.tool 2>/dev/null || echo "$EXECUTIONS"
echo ""

# 检查是否有 schedule 类型的执行
HAS_SCHEDULE=$(echo "$EXECUTIONS" | grep -o '"triggerType":"schedule"' || echo "")

if [ -n "$HAS_SCHEDULE" ]; then
    echo -e "${GREEN}✓ 检测到定时触发的执行记录${NC}"

    # 提取最新的执行 ID
    EXECUTION_ID=$(echo "$EXECUTIONS" | grep -o '"workflowCrName":"[^"]*"' | head -1 | cut -d'"' -f4)

    if [ -n "$EXECUTION_ID" ]; then
        echo "  最新执行 ID: $EXECUTION_ID"
        echo ""

        # 查询执行详情
        echo -e "${YELLOW}步骤 6: 查询执行详情${NC}"
        EXECUTION_DETAIL=$(curl -s "$API_BASE_URL/api/v1/workflows/executions/$EXECUTION_ID")

        echo "执行详情:"
        echo "$EXECUTION_DETAIL" | python3 -c "
import sys, json
data = json.load(sys.stdin)
if 'data' in data:
    exec_data = data['data']
    print(f\"  工作流名称: {exec_data.get('workflow', {}).get('name', 'N/A')}\")
    print(f\"  触发类型: {exec_data.get('triggerType', 'N/A')}\")
    print(f\"  触发者: {exec_data.get('triggeredBy', 'N/A')}\")
    print(f\"  状态: {exec_data.get('phase', 'N/A')}\")
    print(f\"  创建时间: {exec_data.get('createdAt', 'N/A')}\")
" 2>/dev/null || echo "$EXECUTION_DETAIL"
    fi
else
    echo -e "${YELLOW}○ 暂未检测到定时触发的执行（可能需要等待更长时间）${NC}"
    echo "  你可以稍后手动检查: curl $API_BASE_URL/api/v1/workflows/templates/$CANVAS_UUID/executions"
fi

echo ""
echo -e "${GREEN}=== 测试完成 ===${NC}"
echo ""
echo "创建的测试画板："
echo "  1. 定时测试画板（每分钟）: $CANVAS_UUID"
if [ -n "$DAILY_UUID" ]; then
    echo "  2. 每日构建任务（每天凌晨2点）: $DAILY_UUID"
fi
echo ""
echo "查询调度器状态："
echo "  curl $API_BASE_URL/api/v1/scheduler/status"
echo ""
echo "查询执行记录："
echo "  curl $API_BASE_URL/api/v1/workflows/templates/$CANVAS_UUID/executions"
echo ""
echo "禁用定时触发器（将 enabled 改为 false）："
echo "  curl -X PUT $API_BASE_URL/api/v1/workflows/templates/$CANVAS_UUID -d '{...}'"
echo ""
echo "清理测试数据："
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$CANVAS_UUID"
if [ -n "$DAILY_UUID" ]; then
    echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$DAILY_UUID"
fi
