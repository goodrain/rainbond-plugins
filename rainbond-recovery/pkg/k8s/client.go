package k8s

import (
	"context"
	"fmt"

	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

const (
	// RainbondCluster 资源的默认命名空间
	DefaultNamespace = "rbd-system"
	// RainbondCluster 资源的默认名称
	DefaultClusterName = "rainbondcluster"
)

// DatabaseCredentials 数据库凭据
type DatabaseCredentials struct {
	Host     string
	Port     int
	Username string
	Password string
	Name     string
}

// GetKubernetesClient 创建 Kubernetes 动态客户端
func GetKubernetesClient(kubeconfigPath string) (dynamic.Interface, error) {
	var config *rest.Config
	var err error

	if kubeconfigPath != "" {
		// 使用指定的 kubeconfig 文件
		config, err = clientcmd.BuildConfigFromFlags("", kubeconfigPath)
		if err != nil {
			return nil, fmt.Errorf("failed to build config from kubeconfig: %w", err)
		}
	} else {
		// 使用集群内配置
		config, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to get in-cluster config: %w", err)
		}
	}

	// 创建动态客户端
	client, err := dynamic.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create dynamic client: %w", err)
	}

	return client, nil
}

// GetRainbondCluster 获取 RainbondCluster 资源
func GetRainbondCluster(client dynamic.Interface, namespace, name string) (*RainbondCluster, error) {
	// 定义 RainbondCluster 的 GVR (Group/Version/Resource)
	gvr := schema.GroupVersionResource{
		Group:    "rainbond.io",
		Version:  "v1alpha1",
		Resource: "rainbondclusters",
	}

	// 获取资源
	ctx := context.Background()
	unstructuredObj, err := client.Resource(gvr).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get RainbondCluster: %w", err)
	}

	// 转换为 RainbondCluster 结构体
	cluster, err := unstructuredToRainbondCluster(unstructuredObj)
	if err != nil {
		return nil, fmt.Errorf("failed to convert unstructured to RainbondCluster: %w", err)
	}

	return cluster, nil
}

// unstructuredToRainbondCluster 将 unstructured 对象转换为 RainbondCluster
func unstructuredToRainbondCluster(obj *unstructured.Unstructured) (*RainbondCluster, error) {
	cluster := &RainbondCluster{}

	// 获取 spec
	spec, found, err := unstructured.NestedMap(obj.Object, "spec")
	if err != nil {
		return nil, err
	}
	if !found {
		return cluster, nil
	}

	// 解析 regionDatabase
	if regionDB, found, _ := unstructured.NestedMap(spec, "regionDatabase"); found {
		cluster.Spec.RegionDatabase = parseDatabaseConfig(regionDB)
	}

	// 解析 uiDatabase
	if uiDB, found, _ := unstructured.NestedMap(spec, "uiDatabase"); found {
		cluster.Spec.UIDatabase = parseDatabaseConfig(uiDB)
	}

	return cluster, nil
}

// parseDatabaseConfig 解析数据库配置
func parseDatabaseConfig(data map[string]interface{}) *DatabaseConfig {
	config := &DatabaseConfig{}

	if host, ok := data["host"].(string); ok {
		config.Host = host
	}
	if port, ok := data["port"].(int64); ok {
		config.Port = int(port)
	}
	if username, ok := data["username"].(string); ok {
		config.Username = username
	}
	if password, ok := data["password"].(string); ok {
		config.Password = password
	}
	if name, ok := data["name"].(string); ok {
		config.Name = name
	}

	return config
}

// getPasswordFromDeployment 从 rbd-app-ui deployment 获取数据库密码
func getPasswordFromDeployment(client dynamic.Interface) string {
	// 定义 Deployment 的 GVR
	gvr := schema.GroupVersionResource{
		Group:    "apps",
		Version:  "v1",
		Resource: "deployments",
	}

	ctx := context.Background()
	deployment, err := client.Resource(gvr).Namespace(DefaultNamespace).Get(ctx, "rbd-app-ui", metav1.GetOptions{})
	if err != nil {
		logrus.Debugf("Failed to get rbd-app-ui deployment: %v", err)
		return ""
	}

	// 从 spec.template.spec.containers[].env 中查找 MYSQL_PASS
	containers, found, err := unstructured.NestedSlice(deployment.Object, "spec", "template", "spec", "containers")
	if err != nil || !found {
		logrus.Debug("Failed to get containers from deployment")
		return ""
	}

	for _, containerObj := range containers {
		container, ok := containerObj.(map[string]interface{})
		if !ok {
			continue
		}

		envVars, found, _ := unstructured.NestedSlice(container, "env")
		if !found {
			continue
		}

		for _, envObj := range envVars {
			env, ok := envObj.(map[string]interface{})
			if !ok {
				continue
			}

			name, _, _ := unstructured.NestedString(env, "name")
			if name == "MYSQL_PASS" {
				value, _, _ := unstructured.NestedString(env, "value")
				if value != "" {
					logrus.Info("Found MYSQL_PASS from rbd-app-ui deployment")
					return value
				}
			}
		}
	}

	logrus.Debug("MYSQL_PASS not found in rbd-app-ui deployment")
	return ""
}

// GetDatabaseConfigFromRainbondCluster 从 RainbondCluster 获取数据库配置
// 返回 console 和 region 数据库配置,如果失败则返回 nil
// 降级策略：如果从 RainbondCluster 读取失败，尝试从 rbd-app-ui deployment 读取密码，并使用固定配置
func GetDatabaseConfigFromRainbondCluster(kubeconfigPath string) (console *DatabaseCredentials, region *DatabaseCredentials) {
	// 创建 Kubernetes 客户端
	client, err := GetKubernetesClient(kubeconfigPath)
	if err != nil {
		logrus.Debugf("Failed to create Kubernetes client: %v", err)
		return nil, nil
	}

	// 获取 RainbondCluster 资源
	cluster, err := GetRainbondCluster(client, DefaultNamespace, DefaultClusterName)
	if err != nil {
		logrus.Debugf("Failed to get RainbondCluster resource: %v", err)
		// 降级：尝试从 rbd-app-ui deployment 读取密码
		password := getPasswordFromDeployment(client)
		if password != "" {
			logrus.Info("Using fallback database config from rbd-app-ui deployment")
			console = &DatabaseCredentials{
				Host:     "rbd-db-rw.rbd-system.svc.cluster.local",
				Port:     3306,
				Username: "root",
				Password: password,
				Name:     "console",
			}
			region = &DatabaseCredentials{
				Host:     "rbd-db-rw.rbd-system.svc.cluster.local",
				Port:     3306,
				Username: "root",
				Password: password,
				Name:     "region",
			}
			return console, region
		}
		return nil, nil
	}

	// 提取 console 数据库配置
	if cluster.Spec.UIDatabase != nil && cluster.Spec.UIDatabase.Host != "" {
		console = &DatabaseCredentials{
			Host:     cluster.Spec.UIDatabase.Host,
			Port:     cluster.Spec.UIDatabase.Port,
			Username: cluster.Spec.UIDatabase.Username,
			Password: cluster.Spec.UIDatabase.Password,
			Name:     cluster.Spec.UIDatabase.Name,
		}
		logrus.Info("Loaded console database config from RainbondCluster")
	}

	// 提取 region 数据库配置
	if cluster.Spec.RegionDatabase != nil && cluster.Spec.RegionDatabase.Host != "" {
		region = &DatabaseCredentials{
			Host:     cluster.Spec.RegionDatabase.Host,
			Port:     cluster.Spec.RegionDatabase.Port,
			Username: cluster.Spec.RegionDatabase.Username,
			Password: cluster.Spec.RegionDatabase.Password,
			Name:     cluster.Spec.RegionDatabase.Name,
		}
		logrus.Info("Loaded region database config from RainbondCluster")
	}

	// 如果从 RainbondCluster 读取到的配置不完整，尝试使用降级方案
	if (console == nil || region == nil) {
		password := getPasswordFromDeployment(client)
		if password != "" {
			logrus.Info("Using fallback database config from rbd-app-ui deployment")
			if console == nil {
				console = &DatabaseCredentials{
					Host:     "rbd-db-rw.rbd-system.svc.cluster.local",
					Port:     3306,
					Username: "root",
					Password: password,
					Name:     "console",
				}
			}
			if region == nil {
				region = &DatabaseCredentials{
					Host:     "rbd-db-rw.rbd-system.svc.cluster.local",
					Port:     3306,
					Username: "root",
					Password: password,
					Name:     "region",
				}
			}
		}
	}

	return console, region
}
