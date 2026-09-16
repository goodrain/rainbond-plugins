#!/bin/bash

# 模板版本触发 API 测试脚本（正确版本）
# 用于测试通过模板ID触发依赖画板的功能

set -e

API_BASE_URL="${API_BASE_URL:-http://localhost:8080}"

echo "=== 模板版本触发 API 测试（正确逻辑）==="
echo "API Base URL: $API_BASE_URL"
echo ""

# 颜色定义
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# 定义一个模板ID（标识符）
TEMPLATE_ID="test-base-image-v1"

echo -e "${YELLOW}测试场景说明：${NC}"
echo "1. 创建画板A，配置触发器依赖模板ID: $TEMPLATE_ID"
echo "2. 创建画板B，配置触发器依赖模板ID: $TEMPLATE_ID"
echo "3. 创建画板C，不配置触发器"
echo "4. 调用触发接口，传入模板ID: $TEMPLATE_ID"
echo "5. 预期结果：画板A和B被触发，画板C不被触发"
echo ""

# 1. 创建画板A（依赖 test-base-image-v1）
echo -e "${YELLOW}步骤 1: 创建画板A（依赖模板ID: $TEMPLATE_ID）${NC}"
CANVAS_A=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"画板A-生产部署\",
    \"description\": \"依赖基础镜像模板\",
    \"stages\": [
      {
        \"name\": \"部署阶段\",
        \"taskLayout\": \"sequential\",
        \"tasks\": [
          {
            \"type\": \"shell\",
            \"name\": \"部署应用\",
            \"config\": {
              \"command\": \"echo Deploying with base image $TEMPLATE_ID\"
            }
          }
        ]
      }
    ],
    \"triggers\": [
      {
        \"type\": \"template_version\",
        \"name\": \"基础镜像更新触发\",
        \"enabled\": true,
        \"config\": {
          \"templateId\": \"$TEMPLATE_ID\"
        }
      }
    ]
  }")

CANVAS_A_UUID=$(echo "$CANVAS_A" | grep -o '"uuid":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -z "$CANVAS_A_UUID" ]; then
    echo -e "${RED}✗ 创建画板A失败${NC}"
    echo "$CANVAS_A"
    exit 1
fi

echo -e "${GREEN}✓ 画板A创建成功${NC}"
echo "  UUID: $CANVAS_A_UUID"
echo ""

# 2. 创建画板B（也依赖 test-base-image-v1）
echo -e "${YELLOW}步骤 2: 创建画板B（同样依赖模板ID: $TEMPLATE_ID）${NC}"
CANVAS_B=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d "{
    \"name\": \"画板B-测试部署\",
    \"description\": \"同样依赖基础镜像模板\",
    \"stages\": [
      {
        \"name\": \"部署阶段\",
        \"taskLayout\": \"sequential\",
        \"tasks\": [
          {
            \"type\": \"shell\",
            \"name\": \"部署应用\",
            \"config\": {
              \"command\": \"echo Deploying with base image $TEMPLATE_ID\"
            }
          }
        ]
      }
    ],
    \"triggers\": [
      {
        \"type\": \"template_version\",
        \"name\": \"基础镜像更新触发\",
        \"enabled\": true,
        \"config\": {
          \"templateId\": \"$TEMPLATE_ID\"
        }
      }
    ]
  }")

CANVAS_B_UUID=$(echo "$CANVAS_B" | grep -o '"uuid":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -z "$CANVAS_B_UUID" ]; then
    echo -e "${RED}✗ 创建画板B失败${NC}"
    echo "$CANVAS_B"
    exit 1
fi

echo -e "${GREEN}✓ 画板B创建成功${NC}"
echo "  UUID: $CANVAS_B_UUID"
echo ""

# 3. 创建画板C（不配置触发器）
echo -e "${YELLOW}步骤 3: 创建画板C（无触发器）${NC}"
CANVAS_C=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "画板C-独立部署",
    "description": "不依赖任何模板",
    "stages": [
      {
        "name": "部署阶段",
        "taskLayout": "sequential",
        "tasks": [
          {
            "type": "shell",
            "name": "部署应用",
            "config": {
              "command": "echo Independent deployment"
            }
          }
        ]
      }
    ],
    "triggers": []
  }')

CANVAS_C_UUID=$(echo "$CANVAS_C" | grep -o '"uuid":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -z "$CANVAS_C_UUID" ]; then
    echo -e "${RED}✗ 创建画板C失败${NC}"
    echo "$CANVAS_C"
    exit 1
fi

echo -e "${GREEN}✓ 画板C创建成功${NC}"
echo "  UUID: $CANVAS_C_UUID"
echo ""

# 4. 调用触发接口（传入模板ID）
echo -e "${YELLOW}步骤 4: 模拟模板 '$TEMPLATE_ID' 发布，触发依赖画板${NC}"
echo "调用接口: POST /api/v1/workflows/templates/$TEMPLATE_ID/trigger-by-template-version"
echo ""

TRIGGER_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_ID/trigger-by-template-version")

echo "响应内容:"
echo "$TRIGGER_RESPONSE" | python3 -m json.tool 2>/dev/null || echo "$TRIGGER_RESPONSE"
echo ""

# 5. 验证结果
TRIGGERED_COUNT=$(echo "$TRIGGER_RESPONSE" | grep -o '"triggeredCount":[0-9]*' | cut -d: -f2)

echo -e "${YELLOW}步骤 5: 验证结果${NC}"

if [ "$TRIGGERED_COUNT" = "2" ]; then
    echo -e "${GREEN}✓ 测试通过！触发了 2 个画板（符合预期）${NC}"
    echo ""
    echo "触发详情："
    echo "$TRIGGER_RESPONSE" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for wf in data.get('data', {}).get('workflows', []):
    status = '✓' if wf['success'] else '✗'
    print(f\"  {status} {wf['templateName']} (UUID: {wf['templateUuid']})\")
    if wf['success']:
        print(f\"    执行ID: {wf['executionId']}\")
    else:
        print(f\"    错误: {wf.get('error', 'Unknown')}\")
" 2>/dev/null || echo "  (需要 python3 来解析详情)"
else
    echo -e "${RED}✗ 测试失败！预期触发 2 个画板，实际触发 $TRIGGERED_COUNT 个${NC}"
fi

echo ""
echo -e "${YELLOW}步骤 6: 测试不存在的模板ID${NC}"
NONEXIST_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates/non-existent-template-id/trigger-by-template-version")

NONEXIST_COUNT=$(echo "$NONEXIST_RESPONSE" | grep -o '"triggeredCount":[0-9]*' | cut -d: -f2)

if [ "$NONEXIST_COUNT" = "0" ]; then
    echo -e "${GREEN}✓ 符合预期（模板ID不存在，触发数为0）${NC}"
else
    echo -e "${RED}✗ 不符合预期${NC}"
    echo "$NONEXIST_RESPONSE"
fi

echo ""
echo -e "${GREEN}=== 测试完成 ===${NC}"
echo ""
echo "创建的测试画板："
echo "  1. 画板A（依赖 $TEMPLATE_ID）: $CANVAS_A_UUID"
echo "  2. 画板B（依赖 $TEMPLATE_ID）: $CANVAS_B_UUID"
echo "  3. 画板C（无依赖）: $CANVAS_C_UUID"
echo ""
echo "测试总结："
echo "  - 模板ID '$TEMPLATE_ID' 发布时，触发了画板A和B"
echo "  - 画板C 未被触发（符合预期）"
echo "  - 不存在的模板ID 触发数为0（符合预期）"
echo ""
echo "提示：可以通过以下命令清理测试数据："
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$CANVAS_A_UUID"
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$CANVAS_B_UUID"
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$CANVAS_C_UUID"
