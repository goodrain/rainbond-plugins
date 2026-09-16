#!/bin/bash
# 一键修复所有 RBAC 权限问题
# 同时修复 API 服务和 Operator 的权限配置

set -e

NAMESPACE="${1:-liushuixian}"

echo "========================================="
echo "一键修复 RBD Pipeline RBAC 权限"
echo "========================================="
echo "Namespace: $NAMESPACE"
echo ""
echo "将为以下组件配置权限："
echo "  1. API 服务 (rbd-pipeline-api)"
echo "  2. Operator (rbd-pipeline-operator)"
echo ""

# 1. 修复 API 服务 RBAC
echo "========================================="
echo "步骤 1: 修复 API 服务 RBAC"
echo "========================================="
bash rbd-pipeline-api/deploy/fix-rbac.sh $NAMESPACE
echo ""

# 2. 修复 Operator RBAC
echo "========================================="
echo "步骤 2: 修复 Operator RBAC"
echo "========================================="
bash rbd-pipeline-operator/deploy/fix-operator-rbac.sh $NAMESPACE
echo ""

# 3. 更新 Deployment
echo "========================================="
echo "步骤 3: 更新 Deployment 配置"
echo "========================================="

echo "[1/2] 更新 API 服务 Deployment"
if kubectl get deployment rbd-pipeline-api -n $NAMESPACE &>/dev/null; then
    kubectl patch deployment rbd-pipeline-api -n $NAMESPACE \
      -p '{"spec":{"template":{"spec":{"serviceAccountName":"rbd-pipeline-api"}}}}' || true
    echo "✓ API 服务 Deployment 已更新"
else
    echo "○ API 服务 Deployment 不存在，跳过"
fi
echo ""

echo "[2/2] 更新 Operator Deployment"
if kubectl get deployment rbd-pipeline-operator -n $NAMESPACE &>/dev/null; then
    kubectl patch deployment rbd-pipeline-operator -n $NAMESPACE \
      -p '{"spec":{"template":{"spec":{"serviceAccountName":"rbd-pipeline-operator"}}}}' || true
    echo "✓ Operator Deployment 已更新"
else
    echo "○ Operator Deployment 不存在，跳过"
fi
echo ""

# 4. 重启服务
echo "========================================="
echo "步骤 4: 重启服务"
echo "========================================="

echo "[1/2] 重启 API 服务"
if kubectl get deployment rbd-pipeline-api -n $NAMESPACE &>/dev/null; then
    kubectl rollout restart deployment/rbd-pipeline-api -n $NAMESPACE
    echo "✓ API 服务已重启"
else
    echo "○ API 服务 Deployment 不存在，跳过"
fi
echo ""

echo "[2/2] 重启 Operator"
if kubectl get deployment rbd-pipeline-operator -n $NAMESPACE &>/dev/null; then
    kubectl rollout restart deployment/rbd-pipeline-operator -n $NAMESPACE
    echo "✓ Operator 已重启"
else
    echo "○ Operator Deployment 不存在，跳过"
fi
echo ""

# 5. 等待服务就绪
echo "========================================="
echo "步骤 5: 等待服务就绪"
echo "========================================="

if kubectl get deployment rbd-pipeline-api -n $NAMESPACE &>/dev/null; then
    echo "等待 API 服务就绪..."
    kubectl rollout status deployment/rbd-pipeline-api -n $NAMESPACE --timeout=60s || echo "⚠ API 服务重启超时"
fi

if kubectl get deployment rbd-pipeline-operator -n $NAMESPACE &>/dev/null; then
    echo "等待 Operator 就绪..."
    kubectl rollout status deployment/rbd-pipeline-operator -n $NAMESPACE --timeout=60s || echo "⚠ Operator 重启超时"
fi
echo ""

# 6. 验证
echo "========================================="
echo "步骤 6: 验证配置"
echo "========================================="

echo "[1/3] 检查 API 服务"
if kubectl get pods -n $NAMESPACE -l app=rbd-pipeline-api &>/dev/null; then
    POD_NAME=$(kubectl get pods -n $NAMESPACE -l app=rbd-pipeline-api -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || echo "")
    if [ -n "$POD_NAME" ]; then
        SA=$(kubectl get pod $POD_NAME -n $NAMESPACE -o jsonpath='{.spec.serviceAccountName}')
        if [ "$SA" = "rbd-pipeline-api" ]; then
            echo "✓ API 服务使用正确的 ServiceAccount: $SA"
        else
            echo "⚠ API 服务使用了错误的 ServiceAccount: $SA（应该是 rbd-pipeline-api）"
        fi
    fi
else
    echo "○ API 服务未运行"
fi
echo ""

echo "[2/3] 检查 Operator"
if kubectl get pods -n $NAMESPACE -l app=rbd-pipeline-operator &>/dev/null; then
    POD_NAME=$(kubectl get pods -n $NAMESPACE -l app=rbd-pipeline-operator -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || echo "")
    if [ -n "$POD_NAME" ]; then
        SA=$(kubectl get pod $POD_NAME -n $NAMESPACE -o jsonpath='{.spec.serviceAccountName}')
        if [ "$SA" = "rbd-pipeline-operator" ]; then
            echo "✓ Operator 使用正确的 ServiceAccount: $SA"
        else
            echo "⚠ Operator 使用了错误的 ServiceAccount: $SA（应该是 rbd-pipeline-operator）"
        fi
    fi
else
    echo "○ Operator 未运行"
fi
echo ""

echo "[3/3] 检查权限"
API_SA="system:serviceaccount:$NAMESPACE:rbd-pipeline-api"
OPERATOR_SA="system:serviceaccount:$NAMESPACE:rbd-pipeline-operator"

if kubectl auth can-i create workflows.workflow.rainbond.io --as=$API_SA &>/dev/null; then
    echo "✓ API 服务权限正常（可以创建 Workflow）"
else
    echo "✗ API 服务权限不足"
fi

if kubectl auth can-i list workflows.workflow.rainbond.io --as=$OPERATOR_SA &>/dev/null && \
   kubectl auth can-i list jobs.batch --as=$OPERATOR_SA &>/dev/null; then
    echo "✓ Operator 权限正常（可以监听 Workflow 和 Job）"
else
    echo "✗ Operator 权限不足"
fi
echo ""

# 7. 完成
echo "========================================="
echo "修复完成"
echo "========================================="
echo ""
echo "查看服务日志："
echo "  API 服务: kubectl logs -n $NAMESPACE -l app=rbd-pipeline-api -f"
echo "  Operator: kubectl logs -n $NAMESPACE -l app=rbd-pipeline-operator -f"
echo ""
echo "测试创建 Workflow："
echo "  curl -X POST http://api-url/api/v1/workflows/templates/{uuid}/execute"
echo ""
echo "查看 Workflow CR："
echo "  kubectl get workflows -n $NAMESPACE"
