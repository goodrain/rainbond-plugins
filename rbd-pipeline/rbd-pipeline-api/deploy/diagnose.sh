#!/bin/bash
# API Service 部署诊断脚本
# 用于检查 RBAC、ServiceAccount 等是否正确配置

set -e

# 检测当前 API 服务部署的 namespace
API_NAMESPACE="${API_NAMESPACE:-}"

echo "========================================="
echo "RBD Pipeline API 部署诊断"
echo "========================================="
echo ""

# 1. 自动检测 API 服务部署的 namespace
echo "[1/7] 检测 API 服务部署位置"
if [ -z "$API_NAMESPACE" ]; then
    API_NAMESPACES=$(kubectl get pods --all-namespaces -l app=rbd-pipeline-api -o jsonpath='{.items[*].metadata.namespace}' | tr ' ' '\n' | sort -u)

    if [ -z "$API_NAMESPACES" ]; then
        echo "○ 未找到运行中的 API 服务 Pod"
        echo "  可能原因："
        echo "  1. API 服务尚未部署"
        echo "  2. Pod 标签不是 app=rbd-pipeline-api"
        echo ""
        echo "请指定 API 服务部署的 namespace："
        echo "  export API_NAMESPACE=your-namespace"
        echo "  bash diagnose.sh"
        exit 1
    fi

    if [ $(echo "$API_NAMESPACES" | wc -l) -gt 1 ]; then
        echo "⚠ 发现多个 namespace 中有 API 服务："
        echo "$API_NAMESPACES"
        echo ""
        echo "请指定要诊断的 namespace："
        echo "  export API_NAMESPACE=namespace-name"
        echo "  bash diagnose.sh"
        exit 1
    fi

    API_NAMESPACE=$API_NAMESPACES
fi

echo "✓ API 服务部署在 namespace: $API_NAMESPACE"
echo ""
echo "重要说明："
echo "  - Workflow CR 会自动创建在 $API_NAMESPACE（与 API 服务相同）"
echo "  - Operator 也应该部署在 $API_NAMESPACE 监听 Workflow CR"
echo "  - 或者 Operator 使用 ClusterRole 跨 namespace 监听"
echo ""

# 2. 检查 API 服务 Pod
echo "[2/7] 检查 API 服务 Pod"
PODS=$(kubectl get pods -n $API_NAMESPACE -l app=rbd-pipeline-api -o name 2>/dev/null || true)
if [ -z "$PODS" ]; then
    echo "✗ 未找到 API 服务 Pod"
    exit 1
fi

POD_NAME=$(echo "$PODS" | head -1 | sed 's|pod/||')
POD_STATUS=$(kubectl get pod $POD_NAME -n $API_NAMESPACE -o jsonpath='{.status.phase}')
echo "✓ Pod: $POD_NAME"
echo "  状态: $POD_STATUS"

# 检查 Pod 使用的 ServiceAccount
POD_SA=$(kubectl get pod $POD_NAME -n $API_NAMESPACE -o jsonpath='{.spec.serviceAccountName}')
echo "  ServiceAccount: $POD_SA"
echo ""

# 3. 检查 ServiceAccount
echo "[3/7] 检查 ServiceAccount"
if kubectl get serviceaccount rbd-pipeline-api -n $API_NAMESPACE &>/dev/null; then
    echo "✓ ServiceAccount rbd-pipeline-api 存在于 $API_NAMESPACE"
else
    echo "✗ ServiceAccount rbd-pipeline-api 不存在于 $API_NAMESPACE"
    echo "  创建命令: kubectl create sa rbd-pipeline-api -n $API_NAMESPACE"
    echo ""
fi

if [ "$POD_SA" != "rbd-pipeline-api" ]; then
    echo "⚠ Pod 使用的 ServiceAccount ($POD_SA) 不是 rbd-pipeline-api"
    echo "  建议："
    echo "  1. 更新 Deployment 设置 serviceAccountName: rbd-pipeline-api"
    echo "  2. 重新部署 API 服务"
    echo ""
fi
echo ""

# 4. 检查 ClusterRole
echo "[4/7] 检查 ClusterRole"
if kubectl get clusterrole rbd-pipeline-api &>/dev/null; then
    echo "✓ ClusterRole rbd-pipeline-api 存在"
else
    echo "✗ ClusterRole rbd-pipeline-api 不存在"
    echo "  创建命令: kubectl apply -f deploy/rbac.yaml"
    exit 1
fi
echo ""

# 5. 检查 ClusterRoleBinding
echo "[5/7] 检查 ClusterRoleBinding"
BINDING_NAME="rbd-pipeline-api"
if [ "$API_NAMESPACE" != "rbd-pipeline" ]; then
    BINDING_NAME="rbd-pipeline-api-$API_NAMESPACE"
fi

if kubectl get clusterrolebinding $BINDING_NAME &>/dev/null; then
    echo "✓ ClusterRoleBinding $BINDING_NAME 存在"

    # 验证绑定
    BOUND_SA=$(kubectl get clusterrolebinding $BINDING_NAME -o jsonpath='{.subjects[0].name}')
    BOUND_NS=$(kubectl get clusterrolebinding $BINDING_NAME -o jsonpath='{.subjects[0].namespace}')

    echo "  绑定: $BOUND_NS/$BOUND_SA"

    if [ "$BOUND_SA" != "rbd-pipeline-api" ] || [ "$BOUND_NS" != "$API_NAMESPACE" ]; then
        echo "⚠ ClusterRoleBinding 绑定的 ServiceAccount 不正确"
        echo "  期望: $API_NAMESPACE/rbd-pipeline-api"
        echo "  实际: $BOUND_NS/$BOUND_SA"
    fi
else
    echo "✗ ClusterRoleBinding $BINDING_NAME 不存在"
    echo "  如果 API 服务部署在 $API_NAMESPACE，需要创建对应的绑定"
    echo "  请运行: bash deploy/fix-rbac.sh $API_NAMESPACE"
    exit 1
fi
echo ""

# 6. 检查权限
echo "[6/7] 检查权限"
SA_FULL="system:serviceaccount:$API_NAMESPACE:$POD_SA"

echo "  测试 ServiceAccount: $SA_FULL"

# 检查 Workflow 创建权限
if kubectl auth can-i create workflows.workflow.rainbond.io --namespace=$API_NAMESPACE --as=$SA_FULL &>/dev/null; then
    echo "  ✓ 可以在 $API_NAMESPACE 创建 workflows"
else
    echo "  ✗ 无法在 $API_NAMESPACE 创建 workflows"
    echo ""
    echo "  这是主要问题！需要："
    echo "  1. 确保 ClusterRoleBinding 正确绑定"
    echo "  2. 运行: bash deploy/fix-rbac.sh $API_NAMESPACE"
    exit 1
fi

# 检查其他权限
if kubectl auth can-i list workflows.workflow.rainbond.io --as=$SA_FULL &>/dev/null; then
    echo "  ✓ 可以 list workflows"
else
    echo "  ✗ 无法 list workflows"
fi

if kubectl auth can-i get pods --as=$SA_FULL &>/dev/null; then
    echo "  ✓ 可以 get pods"
else
    echo "  ✗ 无法 get pods"
fi
echo ""

# 7. 检查 Workflow CRD
echo "[7/7] 检查 Workflow CRD"
if kubectl get crd workflows.workflow.rainbond.io &>/dev/null; then
    echo "✓ Workflow CRD 已安装"
    CRD_STATUS=$(kubectl get crd workflows.workflow.rainbond.io -o jsonpath='{.status.conditions[?(@.type=="Established")].status}')
    if [ "$CRD_STATUS" = "True" ]; then
        echo "  状态: Established"
    else
        echo "  ⚠ CRD 未完全建立"
    fi
else
    echo "✗ Workflow CRD 未安装"
    echo "  需要先部署 Operator 或手动安装 CRD"
    exit 1
fi
echo ""

echo "========================================="
echo "诊断完成"
echo "========================================="
echo ""

# 检查是否所有检查都通过
if kubectl auth can-i create workflows.workflow.rainbond.io --namespace=$API_NAMESPACE --as=$SA_FULL &>/dev/null && \
   [ "$POD_SA" = "rbd-pipeline-api" ]; then
    echo "✓ 所有检查通过！API 服务应该可以正常工作"
    echo ""
    echo "如果仍然遇到问题，请查看 API 服务日志："
    echo "  kubectl logs -n $API_NAMESPACE $POD_NAME"
else
    echo "⚠ 发现配置问题，请根据上述提示修复"
    echo ""
    echo "快速修复命令："
    echo "  bash deploy/fix-rbac.sh $API_NAMESPACE"
fi
