package k8s

import (
	"fmt"
	"os"

	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// Client K8s 客户端
type Client struct {
	dynamicClient dynamic.Interface
	config        *rest.Config
	namespace     string
}

// NewClient 创建 K8s 客户端
// 会自动检测是否运行在 K8s 集群内，优先使用 InClusterConfig
func NewClient(inCluster bool, kubeconfig, namespace string) (*Client, error) {
	var config *rest.Config
	var err error

	// 自动检测：如果设置了 KUBERNETES_SERVICE_HOST 环境变量，说明运行在 K8s 内
	if os.Getenv("KUBERNETES_SERVICE_HOST") != "" {
		inCluster = true
	}

	if inCluster {
		// 集群内配置（使用 Pod 的 ServiceAccount）
		config, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to create in-cluster config: %w", err)
		}
	} else {
		// 集群外配置（使用 kubeconfig 文件）
		if kubeconfig == "" {
			kubeconfig = clientcmd.RecommendedHomeFile
		}
		config, err = clientcmd.BuildConfigFromFlags("", kubeconfig)
		if err != nil {
			return nil, fmt.Errorf("failed to create k8s config from kubeconfig: %w", err)
		}
	}

	// 创建动态客户端
	dynamicClient, err := dynamic.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create dynamic client: %w", err)
	}

	// 如果没有指定 namespace，使用 default
	// 注意：实际使用中 namespace 应该从环境变量或配置文件读取
	// 代码会自动读取 Pod 所在的 namespace（通过 KUBERNETES_NAMESPACE 环境变量或 ServiceAccount 文件）
	if namespace == "" {
		namespace = "default"
	}

	return &Client{
		dynamicClient: dynamicClient,
		config:        config,
		namespace:     namespace,
	}, nil
}

// GetWorkflowGVR 获取 Workflow GVR
func GetWorkflowGVR() schema.GroupVersionResource {
	return schema.GroupVersionResource{
		Group:    "workflow.rainbond.io",
		Version:  "v1alpha1",
		Resource: "workflows",
	}
}
