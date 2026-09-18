#!/bin/bash
# API Service RBAC 快速修复脚本
# 为指定 namespace 创建 ServiceAccount 和 ClusterRoleBinding

set -e

API_NAMESPACE="${1:-}"

if [ -z "$API_NAMESPACE" ]; then
    echo "用法: bash fix-rbac.sh <api-namespace>"
    echo ""
    echo "示例："
    echo "  bash fix-rbac.sh liushuixian"
    echo "  bash fix-rbac.sh rbd-pipeline"
    exit 1
fi

echo "========================================="
echo "修复 API Service RBAC 配置"
echo "========================================="
echo "API Namespace: $API_NAMESPACE"
echo ""
echo "注意："
echo "  - Workflow CR 会创建在 $API_NAMESPACE（与 API 服务相同）"
echo "  - ServiceAccount 需要在 $API_NAMESPACE 有创建 Workflow 的权限"
echo ""

# 1. 确保 ClusterRole 存在
echo "[1/4] 确保 ClusterRole 存在"
if kubectl get clusterrole rbd-pipeline-api &>/dev/null; then
    echo "✓ ClusterRole rbd-pipeline-api 已存在"
else
    echo "创建 ClusterRole..."
    kubectl apply -f - <<EOF
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: rbd-pipeline-api
  labels:
    app: rbd-pipeline-api
rules:
# Workflow CR 管理
- apiGroups:
  - workflow.rainbond.io
  resources:
  - workflows
  verbs:
  - get
  - list
  - watch
  - create
  - update
  - patch
  - delete

# Workflow CR Status 查询
- apiGroups:
  - workflow.rainbond.io
  resources:
  - workflows/status
  verbs:
  - get
  - update
  - patch

# Pod 查询（用于获取执行日志）
- apiGroups:
  - ""
  resources:
  - pods
  verbs:
  - get
  - list

# Pod 日志查询
- apiGroups:
  - ""
  resources:
  - pods/log
  verbs:
  - get
  - list
EOF
    echo "✓ ClusterRole 已创建"
fi
echo ""

# 2. 确保 Namespace 存在
echo "[2/4] 确保 Namespace 存在"
if kubectl get namespace $API_NAMESPACE &>/dev/null; then
    echo "✓ Namespace $API_NAMESPACE 已存在"
else
    echo "创建 Namespace..."
    kubectl create namespace $API_NAMESPACE
    echo "✓ Namespace 已创建"
fi
echo ""

# 3. 创建 ServiceAccount
echo "[3/4] 创建 ServiceAccount"
if kubectl get serviceaccount rbd-pipeline-api -n $API_NAMESPACE &>/dev/null; then
    echo "✓ ServiceAccount rbd-pipeline-api 已存在于 $API_NAMESPACE"
else
    echo "创建 ServiceAccount..."
    kubectl create serviceaccount rbd-pipeline-api -n $API_NAMESPACE
    kubectl label serviceaccount rbd-pipeline-api -n $API_NAMESPACE app=rbd-pipeline-api
    echo "✓ ServiceAccount 已创建"
fi
echo ""

# 4. 创建 ClusterRoleBinding
echo "[4/4] 创建 ClusterRoleBinding"
BINDING_NAME="rbd-pipeline-api"
if [ "$API_NAMESPACE" != "rbd-pipeline" ]; then
    BINDING_NAME="rbd-pipeline-api-$API_NAMESPACE"
fi

if kubectl get clusterrolebinding $BINDING_NAME &>/dev/null; then
    echo "○ ClusterRoleBinding $BINDING_NAME 已存在，删除重建..."
    kubectl delete clusterrolebinding $BINDING_NAME
fi

echo "创建 ClusterRoleBinding..."
kubectl create clusterrolebinding $BINDING_NAME \
    --clusterrole=rbd-pipeline-api \
    --serviceaccount=$API_NAMESPACE:rbd-pipeline-api

kubectl label clusterrolebinding $BINDING_NAME app=rbd-pipeline-api
echo "✓ ClusterRoleBinding 已创建"
echo ""

echo "========================================="
echo "RBAC 配置完成"
echo "========================================="
echo ""

# 验证权限
echo "验证权限..."
SA_FULL="system:serviceaccount:$API_NAMESPACE:rbd-pipeline-api"

if kubectl auth can-i create workflows.workflow.rainbond.io --as=$SA_FULL &>/dev/null; then
    echo "✓ 权限验证通过"
    echo ""
    echo "接下来："
    echo "1. 确保 Deployment 使用正确的 ServiceAccount:"
    echo "   spec.template.spec.serviceAccountName: rbd-pipeline-api"
    echo ""
    echo "2. 重启 API 服务以应用新权限:"
    echo "   kubectl rollout restart deployment/rbd-pipeline-api -n $API_NAMESPACE"
    echo ""
    echo "3. 查看日志验证:"
    echo "   kubectl logs -n $API_NAMESPACE -l app=rbd-pipeline-api -f"
else
    echo "✗ 权限验证失败"
    echo ""
    echo "请等待几秒后重试，或手动检查:"
    echo "  kubectl auth can-i create workflows.workflow.rainbond.io --as=$SA_FULL"
fi
