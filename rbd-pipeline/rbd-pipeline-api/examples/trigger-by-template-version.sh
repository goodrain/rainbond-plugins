#!/bin/bash

# 模板版本触发 API 测试脚本
# 用于测试通过模板版本触发工作流的功能

set -e

API_BASE_URL="${API_BASE_URL:-http://localhost:8080}"

echo "=== 模板版本触发 API 测试 ==="
echo "API Base URL: $API_BASE_URL"
echo ""

# 颜色定义
GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# 1. 创建一个带有 template_version 触发器的模板
echo -e "${YELLOW}步骤 1: 创建带有 template_version 触发器的模板${NC}"
TEMPLATE_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "测试模板-版本触发",
    "description": "用于测试模板版本触发功能",
    "stages": [
      {
        "name": "构建阶段",
        "taskLayout": "sequential",
        "tasks": [
          {
            "type": "shell",
            "name": "打印消息",
            "config": {
              "command": "echo Hello from triggered workflow"
            }
          }
        ]
      }
    ],
    "triggers": [
      {
        "type": "template_version",
        "name": "模板版本变化触发",
        "enabled": true,
        "config": {
          "templateId": "tpl-001",
          "autoTrigger": true
        }
      }
    ]
  }')

TEMPLATE_UUID=$(echo "$TEMPLATE_RESPONSE" | grep -o '"uuid":"[^"]*"' | cut -d'"' -f4)

if [ -z "$TEMPLATE_UUID" ]; then
    echo -e "${RED}✗ 创建模板失败${NC}"
    echo "$TEMPLATE_RESPONSE"
    exit 1
fi

echo -e "${GREEN}✓ 模板创建成功${NC}"
echo "  模板 UUID: $TEMPLATE_UUID"
echo ""

# 2. 调用触发接口（应该触发）
echo -e "${YELLOW}步骤 2: 调用触发接口（预期：触发成功）${NC}"
TRIGGER_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID/trigger-by-template-version")

echo "$TRIGGER_RESPONSE" | grep -q '"triggered":true'
if [ $? -eq 0 ]; then
    echo -e "${GREEN}✓ 触发成功${NC}"
    EXECUTION_ID=$(echo "$TRIGGER_RESPONSE" | grep -o '"executionId":"[^"]*"' | cut -d'"' -f4)
    echo "  执行 ID: $EXECUTION_ID"
else
    echo -e "${RED}✗ 触发失败（预期应该触发）${NC}"
    echo "$TRIGGER_RESPONSE"
fi
echo ""

# 3. 创建一个没有触发器的模板
echo -e "${YELLOW}步骤 3: 创建没有触发器的模板${NC}"
TEMPLATE_NO_TRIGGER=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "测试模板-无触发器",
    "description": "没有配置触发器的模板",
    "stages": [
      {
        "name": "构建阶段",
        "taskLayout": "sequential",
        "tasks": [
          {
            "type": "shell",
            "name": "打印消息",
            "config": {
              "command": "echo Hello"
            }
          }
        ]
      }
    ],
    "triggers": []
  }')

TEMPLATE_UUID_NO_TRIGGER=$(echo "$TEMPLATE_NO_TRIGGER" | grep -o '"uuid":"[^"]*"' | cut -d'"' -f4)

if [ -z "$TEMPLATE_UUID_NO_TRIGGER" ]; then
    echo -e "${RED}✗ 创建模板失败${NC}"
    echo "$TEMPLATE_NO_TRIGGER"
    exit 1
fi

echo -e "${GREEN}✓ 模板创建成功${NC}"
echo "  模板 UUID: $TEMPLATE_UUID_NO_TRIGGER"
echo ""

# 4. 调用触发接口（不应该触发）
echo -e "${YELLOW}步骤 4: 调用触发接口（预期：不触发）${NC}"
NO_TRIGGER_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID_NO_TRIGGER/trigger-by-template-version")

echo "$NO_TRIGGER_RESPONSE" | grep -q '"triggered":false'
if [ $? -eq 0 ]; then
    echo -e "${GREEN}✓ 符合预期（未触发）${NC}"
    MESSAGE=$(echo "$NO_TRIGGER_RESPONSE" | grep -o '"message":"[^"]*"' | tail -1 | cut -d'"' -f4)
    echo "  说明: $MESSAGE"
else
    echo -e "${RED}✗ 不符合预期（预期不应该触发）${NC}"
    echo "$NO_TRIGGER_RESPONSE"
fi
echo ""

# 5. 创建一个带有禁用触发器的模板
echo -e "${YELLOW}步骤 5: 创建带有禁用触发器的模板${NC}"
TEMPLATE_DISABLED=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "测试模板-禁用触发器",
    "description": "触发器已禁用的模板",
    "stages": [
      {
        "name": "构建阶段",
        "taskLayout": "sequential",
        "tasks": [
          {
            "type": "shell",
            "name": "打印消息",
            "config": {
              "command": "echo Hello"
            }
          }
        ]
      }
    ],
    "triggers": [
      {
        "type": "template_version",
        "name": "禁用的触发器",
        "enabled": false,
        "config": {
          "templateId": "tpl-001",
          "autoTrigger": true
        }
      }
    ]
  }')

TEMPLATE_UUID_DISABLED=$(echo "$TEMPLATE_DISABLED" | grep -o '"uuid":"[^"]*"' | cut -d'"' -f4)

if [ -z "$TEMPLATE_UUID_DISABLED" ]; then
    echo -e "${RED}✗ 创建模板失败${NC}"
    echo "$TEMPLATE_DISABLED"
    exit 1
fi

echo -e "${GREEN}✓ 模板创建成功${NC}"
echo "  模板 UUID: $TEMPLATE_UUID_DISABLED"
echo ""

# 6. 调用触发接口（不应该触发，因为触发器被禁用）
echo -e "${YELLOW}步骤 6: 调用触发接口（预期：不触发，触发器已禁用）${NC}"
DISABLED_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID_DISABLED/trigger-by-template-version")

echo "$DISABLED_RESPONSE" | grep -q '"triggered":false'
if [ $? -eq 0 ]; then
    echo -e "${GREEN}✓ 符合预期（未触发）${NC}"
    MESSAGE=$(echo "$DISABLED_RESPONSE" | grep -o '"message":"[^"]*"' | tail -1 | cut -d'"' -f4)
    echo "  说明: $MESSAGE"
else
    echo -e "${RED}✗ 不符合预期（预期不应该触发）${NC}"
    echo "$DISABLED_RESPONSE"
fi
echo ""

# 7. 测试不存在的模板
echo -e "${YELLOW}步骤 7: 测试不存在的模板（预期：返回错误）${NC}"
ERROR_RESPONSE=$(curl -s -X POST "$API_BASE_URL/api/v1/workflows/templates/non-existent-uuid/trigger-by-template-version")

echo "$ERROR_RESPONSE" | grep -q '"code":1'
if [ $? -eq 0 ]; then
    echo -e "${GREEN}✓ 符合预期（返回错误）${NC}"
else
    echo -e "${RED}✗ 不符合预期（应该返回错误）${NC}"
    echo "$ERROR_RESPONSE"
fi
echo ""

echo -e "${GREEN}=== 测试完成 ===${NC}"
echo ""
echo "创建的测试模板："
echo "  1. 启用触发器: $TEMPLATE_UUID"
echo "  2. 无触发器: $TEMPLATE_UUID_NO_TRIGGER"
echo "  3. 禁用触发器: $TEMPLATE_UUID_DISABLED"
echo ""
echo "提示：可以通过以下命令清理测试数据："
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID"
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID_NO_TRIGGER"
echo "  curl -X DELETE $API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID_DISABLED"
