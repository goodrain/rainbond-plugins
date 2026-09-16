#!/bin/bash
# Operator RBAC 快速修复脚本
# 为指定 namespace 创建 Operator 的 ServiceAccount 和 ClusterRoleBinding

set -e

OPERATOR_NAMESPACE="${1:-}"

if [ -z "$OPERATOR_NAMESPACE" ]; then
    echo "用法: bash fix-operator-rbac.sh <operator-namespace>"
    echo ""
    echo "示例："
    echo "  bash fix-operator-rbac.sh liushuixian"
    echo "  bash fix-operator-rbac.sh rbd-pipeline"
    exit 1
fi

echo "========================================="
echo "修复 Operator RBAC 配置"
echo "========================================="
echo "Operator Namespace: $OPERATOR_NAMESPACE"
echo ""
echo "注意："
echo "  - Operator 需要监听 Workflow CR 和管理 Job"
echo "  - 需要 ClusterRole 权限（跨 namespace 监听）"
echo ""

# 1. 确保 ClusterRole 存在
echo "[1/4] 确保 ClusterRole 存在"
if kubectl get clusterrole rbd-pipeline-operator &>/dev/null; then
    echo "✓ ClusterRole rbd-pipeline-operator 已存在"
else
    echo "创建 ClusterRole..."
    kubectl apply -f - <<EOF
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: rbd-pipeline-operator
  labels:
    app: rbd-pipeline-operator
rules:
# Workflow CR management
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
- apiGroups:
  - workflow.rainbond.io
  resources:
  - workflows/status
  verbs:
  - get
  - update
  - patch
- apiGroups:
  - workflow.rainbond.io
  resources:
  - workflows/finalizers
  verbs:
  - update

# Job management
- apiGroups:
  - batch
  resources:
  - jobs
  verbs:
  - get
  - list
  - watch
  - create
  - update
  - patch
  - delete

# Pod access for logs
- apiGroups:
  - ""
  resources:
  - pods
  verbs:
  - get
  - list
  - watch

# Events
- apiGroups:
  - ""
  resources:
  - events
  verbs:
  - create
  - patch

# Leader election
- apiGroups:
  - coordination.k8s.io
  resources:
  - leases
  verbs:
  - get
  - list
  - watch
  - create
  - update
  - patch
  - delete
EOF
    echo "✓ ClusterRole 已创建"
fi
echo ""

# 2. 确保 Namespace 存在
echo "[2/4] 确保 Namespace 存在"
if kubectl get namespace $OPERATOR_NAMESPACE &>/dev/null; then
    echo "✓ Namespace $OPERATOR_NAMESPACE 已存在"
else
    echo "创建 Namespace..."
    kubectl create namespace $OPERATOR_NAMESPACE
    echo "✓ Namespace 已创建"
fi
echo ""

# 3. 创建 ServiceAccount
echo "[3/4] 创建 ServiceAccount"
if kubectl get serviceaccount rbd-pipeline-operator -n $OPERATOR_NAMESPACE &>/dev/null; then
    echo "✓ ServiceAccount rbd-pipeline-operator 已存在于 $OPERATOR_NAMESPACE"
else
    echo "创建 ServiceAccount..."
    kubectl create serviceaccount rbd-pipeline-operator -n $OPERATOR_NAMESPACE
    kubectl label serviceaccount rbd-pipeline-operator -n $OPERATOR_NAMESPACE app=rbd-pipeline-operator
    echo "✓ ServiceAccount 已创建"
fi
echo ""

# 4. 创建 ClusterRoleBinding
echo "[4/4] 创建 ClusterRoleBinding"
BINDING_NAME="rbd-pipeline-operator"
if [ "$OPERATOR_NAMESPACE" != "rbd-pipeline" ]; then
    BINDING_NAME="rbd-pipeline-operator-$OPERATOR_NAMESPACE"
fi

if kubectl get clusterrolebinding $BINDING_NAME &>/dev/null; then
    echo "○ ClusterRoleBinding $BINDING_NAME 已存在，删除重建..."
    kubectl delete clusterrolebinding $BINDING_NAME
fi

echo "创建 ClusterRoleBinding..."
kubectl create clusterrolebinding $BINDING_NAME \
    --clusterrole=rbd-pipeline-operator \
    --serviceaccount=$OPERATOR_NAMESPACE:rbd-pipeline-operator

kubectl label clusterrolebinding $BINDING_NAME app=rbd-pipeline-operator
echo "✓ ClusterRoleBinding 已创建"
echo ""

echo "========================================="
echo "RBAC 配置完成"
echo "========================================="
echo ""

# 验证权限
echo "验证权限..."
SA_FULL="system:serviceaccount:$OPERATOR_NAMESPACE:rbd-pipeline-operator"

if kubectl auth can-i list workflows.workflow.rainbond.io --as=$SA_FULL &>/dev/null && \
   kubectl auth can-i list jobs.batch --as=$SA_FULL &>/dev/null; then
    echo "✓ 权限验证通过"
    echo ""
    echo "接下来："
    echo "1. 确保 Deployment 使用正确的 ServiceAccount:"
    echo "   spec.template.spec.serviceAccountName: rbd-pipeline-operator"
    echo ""
    echo "2. 重启 Operator 以应用新权限:"
    echo "   kubectl rollout restart deployment/rbd-pipeline-operator -n $OPERATOR_NAMESPACE"
    echo ""
    echo "3. 查看日志验证:"
    echo "   kubectl logs -n $OPERATOR_NAMESPACE -l app=rbd-pipeline-operator -f"
else
    echo "✗ 权限验证失败"
    echo ""
    echo "请等待几秒后重试，或手动检查:"
    echo "  kubectl auth can-i list workflows.workflow.rainbond.io --as=$SA_FULL"
    echo "  kubectl auth can-i list jobs.batch --as=$SA_FULL"
fi
