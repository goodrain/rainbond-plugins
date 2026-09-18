#!/bin/bash
# Operator 部署诊断脚本
# 用于检查 CRD、RBAC、ServiceAccount 等是否正确配置

set -e

NAMESPACE="${NAMESPACE:-rbd-pipeline}"

echo "========================================="
echo "RBD Pipeline Operator 部署诊断"
echo "========================================="
echo ""

# 1. 检查 Namespace
echo "[1/6] 检查 Namespace: $NAMESPACE"
if kubectl get namespace $NAMESPACE &>/dev/null; then
    echo "✓ Namespace $NAMESPACE 存在"
else
    echo "✗ Namespace $NAMESPACE 不存在"
    echo "  创建命令: kubectl create namespace $NAMESPACE"
    exit 1
fi
echo ""

# 2. 检查 Workflow CRD
echo "[2/6] 检查 Workflow CRD"
if kubectl get crd workflows.workflow.rainbond.io &>/dev/null; then
    echo "✓ Workflow CRD 已安装"
    kubectl get crd workflows.workflow.rainbond.io -o jsonpath='{.status.conditions[?(@.type=="Established")].status}' | grep -q "True" && echo "  状态: Established" || echo "  警告: CRD 未完全建立"
else
    echo "✗ Workflow CRD 未安装"
    echo "  安装命令: kubectl apply -f config/crd/bases/workflow.rainbond.io_workflows.yaml"
    exit 1
fi
echo ""

# 3. 检查 ServiceAccount
echo "[3/6] 检查 ServiceAccount"
if kubectl get serviceaccount rbd-pipeline-operator -n $NAMESPACE &>/dev/null; then
    echo "✓ ServiceAccount rbd-pipeline-operator 存在"
else
    echo "✗ ServiceAccount rbd-pipeline-operator 不存在"
    echo "  创建命令: kubectl apply -f config/rbac/service_account.yaml"
    exit 1
fi
echo ""

# 4. 检查 ClusterRole
echo "[4/6] 检查 ClusterRole"
if kubectl get clusterrole rbd-pipeline-operator &>/dev/null; then
    echo "✓ ClusterRole rbd-pipeline-operator 存在"
    echo "  权限检查:"

    # 检查 Workflow 权限
    if kubectl auth can-i list workflows.workflow.rainbond.io --as=system:serviceaccount:$NAMESPACE:rbd-pipeline-operator &>/dev/null; then
        echo "    ✓ 可以 list workflows"
    else
        echo "    ✗ 无法 list workflows"
    fi

    # 检查 Job 权限
    if kubectl auth can-i list jobs.batch --as=system:serviceaccount:$NAMESPACE:rbd-pipeline-operator &>/dev/null; then
        echo "    ✓ 可以 list jobs"
    else
        echo "    ✗ 无法 list jobs"
    fi
else
    echo "✗ ClusterRole rbd-pipeline-operator 不存在"
    echo "  创建命令: kubectl apply -f config/rbac/role.yaml"
    exit 1
fi
echo ""

# 5. 检查 ClusterRoleBinding
echo "[5/6] 检查 ClusterRoleBinding"
if kubectl get clusterrolebinding rbd-pipeline-operator &>/dev/null; then
    echo "✓ ClusterRoleBinding rbd-pipeline-operator 存在"

    # 检查绑定的 ServiceAccount
    SA=$(kubectl get clusterrolebinding rbd-pipeline-operator -o jsonpath='{.subjects[0].name}')
    NS=$(kubectl get clusterrolebinding rbd-pipeline-operator -o jsonpath='{.subjects[0].namespace}')

    if [ "$SA" = "rbd-pipeline-operator" ] && [ "$NS" = "$NAMESPACE" ]; then
        echo "  绑定正确: $NS/$SA"
    else
        echo "  警告: 绑定的 ServiceAccount 不正确 ($NS/$SA)"
    fi
else
    echo "✗ ClusterRoleBinding rbd-pipeline-operator 不存在"
    echo "  创建命令: kubectl apply -f config/rbac/role_binding.yaml"
    exit 1
fi
echo ""

# 6. 检查 Operator Pod
echo "[6/6] 检查 Operator Pod"
if kubectl get deployment rbd-pipeline-operator -n $NAMESPACE &>/dev/null; then
    echo "✓ Operator Deployment 存在"

    # 检查 Pod 状态
    READY=$(kubectl get deployment rbd-pipeline-operator -n $NAMESPACE -o jsonpath='{.status.readyReplicas}')
    DESIRED=$(kubectl get deployment rbd-pipeline-operator -n $NAMESPACE -o jsonpath='{.spec.replicas}')

    if [ "$READY" = "$DESIRED" ]; then
        echo "  Pod 状态: Ready ($READY/$DESIRED)"
    else
        echo "  Pod 状态: Not Ready ($READY/$DESIRED)"
        echo ""
        echo "  Pod 日志:"
        kubectl logs -n $NAMESPACE -l app=rbd-pipeline-operator --tail=20 || true
    fi
else
    echo "○ Operator Deployment 未部署"
    echo "  部署命令: kubectl apply -f config/manager/deployment.yaml"
fi
echo ""

echo "========================================="
echo "诊断完成"
echo "========================================="
echo ""
echo "如果所有检查都通过但 Operator 仍然报错，请查看 Pod 日志:"
echo "  kubectl logs -n $NAMESPACE -l app=rbd-pipeline-operator -f"
