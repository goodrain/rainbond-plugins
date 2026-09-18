#!/bin/bash
# RBD Pipeline Operator 部署脚本
# 按正确顺序部署所有组件

set -e

NAMESPACE="${NAMESPACE:-rbd-pipeline}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_DIR="$(dirname "$SCRIPT_DIR")/config"

echo "========================================="
echo "部署 RBD Pipeline Operator"
echo "========================================="
echo "Namespace: $NAMESPACE"
echo "Config Dir: $CONFIG_DIR"
echo ""

# 1. 创建 Namespace
echo "[1/5] 创建 Namespace"
kubectl create namespace $NAMESPACE --dry-run=client -o yaml | kubectl apply -f -
echo "✓ Namespace $NAMESPACE 已就绪"
echo ""

# 2. 安装 CRD
echo "[2/5] 安装 Workflow CRD"
kubectl apply -f $CONFIG_DIR/crd/bases/workflow.rainbond.io_workflows.yaml
echo "✓ Workflow CRD 已安装"

# 等待 CRD 建立
echo "  等待 CRD 建立..."
kubectl wait --for condition=established --timeout=60s crd/workflows.workflow.rainbond.io
echo "✓ CRD 已建立"
echo ""

# 3. 创建 ServiceAccount
echo "[3/5] 创建 ServiceAccount"
kubectl apply -f $CONFIG_DIR/rbac/service_account.yaml
echo "✓ ServiceAccount 已创建"
echo ""

# 4. 创建 RBAC (ClusterRole + ClusterRoleBinding)
echo "[4/5] 创建 RBAC"
kubectl apply -f $CONFIG_DIR/rbac/role.yaml
kubectl apply -f $CONFIG_DIR/rbac/role_binding.yaml
echo "✓ RBAC 已配置"
echo ""

# 5. 部署 Operator
echo "[5/5] 部署 Operator"
kubectl apply -f $CONFIG_DIR/manager/deployment.yaml
echo "✓ Operator Deployment 已创建"
echo ""

# 等待 Operator 就绪
echo "等待 Operator Pod 就绪..."
kubectl rollout status deployment/rbd-pipeline-operator -n $NAMESPACE --timeout=120s || true
echo ""

echo "========================================="
echo "部署完成"
echo "========================================="
echo ""
echo "查看 Operator 日志:"
echo "  kubectl logs -n $NAMESPACE -l app=rbd-pipeline-operator -f"
echo ""
echo "运行诊断脚本:"
echo "  $SCRIPT_DIR/diagnose.sh"
