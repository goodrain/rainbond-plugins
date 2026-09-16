#!/bin/bash

# 快速测试模板版本触发功能
# 使用方法：./quick-test.sh [模板UUID]

set -e

API_BASE_URL="${API_BASE_URL:-http://localhost:8080}"

if [ -z "$1" ]; then
    echo "使用方法: $0 <模板UUID>"
    echo ""
    echo "示例:"
    echo "  $0 550e8400-e29b-41d4-a716-446655440000"
    echo ""
    echo "或设置环境变量:"
    echo "  API_BASE_URL=http://your-api:8080 $0 <模板UUID>"
    exit 1
fi

TEMPLATE_UUID=$1

echo "=== 测试模板版本触发 ==="
echo "API: $API_BASE_URL"
echo "模板 UUID: $TEMPLATE_UUID"
echo ""

echo "发送请求..."
RESPONSE=$(curl -s -w "\nHTTP_STATUS:%{http_code}" \
    -X POST "$API_BASE_URL/api/v1/workflows/templates/$TEMPLATE_UUID/trigger-by-template-version")

HTTP_STATUS=$(echo "$RESPONSE" | grep "HTTP_STATUS:" | cut -d: -f2)
BODY=$(echo "$RESPONSE" | sed '/HTTP_STATUS:/d')

echo "HTTP 状态码: $HTTP_STATUS"
echo ""
echo "响应内容:"
echo "$BODY" | python3 -m json.tool 2>/dev/null || echo "$BODY"
echo ""

# 检查是否触发成功
if echo "$BODY" | grep -q '"triggered":true'; then
    echo "✓ 工作流已触发"
    EXECUTION_ID=$(echo "$BODY" | grep -o '"executionId":"[^"]*"' | cut -d'"' -f4)
    if [ -n "$EXECUTION_ID" ]; then
        echo "  执行 ID: $EXECUTION_ID"
        echo ""
        echo "查询执行详情:"
        echo "  curl $API_BASE_URL/api/v1/workflows/executions/$EXECUTION_ID"
    fi
elif echo "$BODY" | grep -q '"triggered":false'; then
    echo "○ 未触发（模板没有启用的 template_version 触发器）"
else
    echo "✗ 请求失败"
fi
