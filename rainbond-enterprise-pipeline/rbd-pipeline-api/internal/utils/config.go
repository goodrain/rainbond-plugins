package utils

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

// Config represents the application configuration
type Config struct {
	Server struct {
		Port int
		Mode string
	}

	Database struct {
		Driver          string
		Host            string
		Port            int
		Username        string
		Password        string
		Database        string
		MaxIdleConns    int
		MaxOpenConns    int
		ConnMaxLifetime int
	}

	Kubernetes struct {
		InCluster  bool
		Kubeconfig string
		Namespace  string
	}

	Log struct {
		Level  string
		Format string
		Output string
	}

	Storage struct {
		Type      string
		Endpoint  string
		AccessKey string
		SecretKey string
		Bucket    string
		Region    string
		UseSSL    bool
	}

	Lark struct {
		AppID      string
		AppSecret  string
		APIBaseURL string
	}

	Rainbond struct {
		APIBaseURL string
		Token      string
	}
}

var AppConfig *Config

// LoadConfig loads configuration from environment variables
func LoadConfig() (*Config, error) {
	config := &Config{}

	// Server
	config.Server.Port = getEnvAsInt("RBD_PIPELINE_SERVER_PORT", 8080)
	config.Server.Mode = getEnv("RBD_PIPELINE_SERVER_MODE", "debug")

	// Database
	config.Database.Driver = getEnv("RBD_PIPELINE_DATABASE_DRIVER", "sqlite")
	config.Database.Host = getEnv("RBD_PIPELINE_DATABASE_HOST", "localhost")
	config.Database.Port = getEnvAsInt("RBD_PIPELINE_DATABASE_PORT", 3306)
	config.Database.Username = getEnv("RBD_PIPELINE_DATABASE_USERNAME", "root")
	config.Database.Password = getEnv("RBD_PIPELINE_DATABASE_PASSWORD", "")
	config.Database.Database = getEnv("RBD_PIPELINE_DATABASE_DATABASE", "./data/rbd_pipeline.db")
	config.Database.MaxIdleConns = getEnvAsInt("RBD_PIPELINE_DATABASE_MAX_IDLE_CONNS", 10)
	config.Database.MaxOpenConns = getEnvAsInt("RBD_PIPELINE_DATABASE_MAX_OPEN_CONNS", 100)
	config.Database.ConnMaxLifetime = getEnvAsInt("RBD_PIPELINE_DATABASE_CONN_MAX_LIFETIME", 3600)

	// Kubernetes
	config.Kubernetes.InCluster = getEnvAsBool("RBD_PIPELINE_KUBERNETES_IN_CLUSTER", false)
	config.Kubernetes.Kubeconfig = getEnv("RBD_PIPELINE_KUBERNETES_KUBECONFIG", os.Getenv("HOME")+"/.kube/config")

	// Namespace 优先级：
	// 1. 环境变量 KUBERNETES_NAMESPACE
	// 2. K8s downward API 注入的环境变量（Deployment 中配置）
	// 3. ServiceAccount 命名空间文件（集群内自动挂载）
	// 4. 默认值
	config.Kubernetes.Namespace = getKubernetesNamespace()

	// Log
	config.Log.Level = getEnv("RBD_PIPELINE_LOG_LEVEL", "info")
	config.Log.Format = getEnv("RBD_PIPELINE_LOG_FORMAT", "json")
	config.Log.Output = getEnv("RBD_PIPELINE_LOG_OUTPUT", "stdout")

	// Storage
	config.Storage.Type = getEnv("RBD_PIPELINE_STORAGE_TYPE", "s3")
	config.Storage.Endpoint = getEnv("RBD_PIPELINE_STORAGE_ENDPOINT", "http://localhost:9000")
	config.Storage.AccessKey = getEnv("RBD_PIPELINE_STORAGE_ACCESS_KEY", "minioadmin")
	config.Storage.SecretKey = getEnv("RBD_PIPELINE_STORAGE_SECRET_KEY", "minioadmin")
	config.Storage.Bucket = getEnv("RBD_PIPELINE_STORAGE_BUCKET", "rbd-pipeline-logs")
	config.Storage.Region = getEnv("RBD_PIPELINE_STORAGE_REGION", "us-east-1")
	config.Storage.UseSSL = getEnvAsBool("RBD_PIPELINE_STORAGE_USE_SSL", false)

	// Lark
	config.Lark.AppID = getEnv("RBD_PIPELINE_LARK_APP_ID", "")
	config.Lark.AppSecret = getEnv("RBD_PIPELINE_LARK_APP_SECRET", "")
	config.Lark.APIBaseURL = getEnv("RBD_PIPELINE_LARK_API_BASE_URL", "https://open.feishu.cn")

	// Rainbond
	config.Rainbond.APIBaseURL = getEnv("RAINBOND_API_URL", "http://rbd-app-ui.rbd-system.svc.cluster.local:7070")
	config.Rainbond.Token = getEnv("RAINBOND_API_TOKEN", "")

	AppConfig = config
	return config, nil
}

// GetDatabaseDSN returns the database connection string
func (c *Config) GetDatabaseDSN() string {
	switch c.Database.Driver {
	case "sqlite", "sqlite3":
		// For SQLite, Database field contains the file path
		if c.Database.Database == "" {
			return "./data/rbd_pipeline.db"
		}
		return c.Database.Database

	case "mysql":
		return fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=True&loc=Local",
			c.Database.Username,
			c.Database.Password,
			c.Database.Host,
			c.Database.Port,
			c.Database.Database,
		)

	case "postgres", "postgresql":
		return fmt.Sprintf("host=%s port=%d user=%s password=%s dbname=%s sslmode=disable",
			c.Database.Host,
			c.Database.Port,
			c.Database.Username,
			c.Database.Password,
			c.Database.Database,
		)

	default:
		return ""
	}
}

// Helper functions to get environment variables with default values

func getEnv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func getEnvAsInt(key string, defaultValue int) int {
	valueStr := os.Getenv(key)
	if valueStr == "" {
		return defaultValue
	}
	value, err := strconv.Atoi(valueStr)
	if err != nil {
		return defaultValue
	}
	return value
}

func getEnvAsBool(key string, defaultValue bool) bool {
	valueStr := os.Getenv(key)
	if valueStr == "" {
		return defaultValue
	}
	value, err := strconv.ParseBool(valueStr)
	if err != nil {
		return defaultValue
	}
	return value
}

// getKubernetesNamespace 获取 Kubernetes Namespace
// 优先级：
// 1. 环境变量 KUBERNETES_NAMESPACE（显式配置）
// 2. 环境变量 RBD_PIPELINE_KUBERNETES_NAMESPACE（兼容旧配置）
// 3. ServiceAccount namespace 文件（K8s 自动挂载）
// 4. 默认值 "default"
func getKubernetesNamespace() string {
	// 1. 优先使用 KUBERNETES_NAMESPACE（Deployment 通过 downward API 注入）
	if ns := os.Getenv("KUBERNETES_NAMESPACE"); ns != "" {
		return ns
	}

	// 2. 兼容旧的环境变量名
	if ns := os.Getenv("RBD_PIPELINE_KUBERNETES_NAMESPACE"); ns != "" {
		return ns
	}

	// 3. 从 ServiceAccount 挂载的文件读取（集群内部署）
	// K8s 会自动将 Pod 所在 namespace 写入这个文件
	namespaceFile := "/var/run/secrets/kubernetes.io/serviceaccount/namespace"
	if data, err := os.ReadFile(namespaceFile); err == nil {
		if ns := strings.TrimSpace(string(data)); ns != "" {
			return ns
		}
	}

	// 4. 默认值
	return "default"
}
