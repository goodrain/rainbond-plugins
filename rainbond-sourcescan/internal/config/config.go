package config

import (
	"fmt"
	"os"
	"strings"

	"github.com/joho/godotenv"
)

type Config struct {
	Server     ServerConfig
	Database   DatabaseConfig
	SonarQube  SonarQubeConfig
	MQ         MQConfig
	Source     SourceConfig
	Kubernetes KubernetesConfig
	EventLog   EventLogConfig
}

type ServerConfig struct {
	Port string
}

type DatabaseConfig struct {
	Type string // sqlite, mysql, postgres
	DSN  string // Data Source Name
}

type SonarQubeConfig struct {
	URL                     string
	Token                   string
	BlockBuildOnQualityGate bool // Whether to block build when quality gate fails (default: false)
}

type MQConfig struct {
	Address string
	Topic   string
}

type SourceConfig struct {
	BaseDir string // Base directory for storing source code
	PVCName string // PVC name for source code storage (auto-detected if not set)
}

type KubernetesConfig struct {
	Namespace       string // Kubernetes namespace
	ScannerImage    string // SonarQube scanner image
	JobTimeout      int    // Job timeout in minutes
	UseNodeAffinity bool   // Whether to use node affinity for LocalPath
	// Resource limits for scanner jobs
	MemoryRequest string // Memory request (e.g., "512Mi", "1Gi")
	MemoryLimit   string // Memory limit (e.g., "2Gi", "4Gi")
	CPURequest    string // CPU request (e.g., "500m", "1")
	CPULimit      string // CPU limit (e.g., "2", "4")
}

type EventLogConfig struct {
	Address string // EventLog gRPC server address
}

func Load() (*Config, error) {
	// Load .env file if exists
	_ = godotenv.Load()

	cfg := &Config{
		Server: ServerConfig{
			Port: getEnv("SERVER_PORT", "8080"),
		},
		Database: DatabaseConfig{
			Type: getEnv("DB_TYPE", "sqlite"),
			DSN:  getEnv("DB_DSN", "./data/sourcescan.db"),
		},
		SonarQube: SonarQubeConfig{
			URL:                     buildSonarQubeURL(),
			Token:                   getEnv("SONARQUBE_TOKEN", ""),
			BlockBuildOnQualityGate: getEnvBool("BLOCK_BUILD_ON_QUALITY_GATE", false),
		},
		MQ: MQConfig{
			Address: getEnv("MQ_ADDRESS", "rbd-mq.rbd-system.svc.cluster.local:6300"),
			Topic:   getEnv("MQ_TOPIC", "source-scan"),
		},
		Source: SourceConfig{
			BaseDir: getEnv("SOURCE_BASE_DIR", "/source-code"),
			PVCName: getEnv("SOURCE_PVC_NAME", ""), // Empty = auto-detect from current pod
		},
		Kubernetes: KubernetesConfig{
			Namespace:       getCurrentNamespace(),
			ScannerImage:    getEnv("SCANNER_IMAGE", "registry.cn-hangzhou.aliyuncs.com/zhangqihang/sonar-scanner-cli:latest"),
			JobTimeout:      getEnvInt("JOB_TIMEOUT", 30),
			UseNodeAffinity: getEnvBool("USE_NODE_AFFINITY", true),
			// Resource limits - defaults provide reasonable values for most projects
			MemoryRequest: getEnv("SCANNER_MEMORY_REQUEST", "1Gi"),
			MemoryLimit:   getEnv("SCANNER_MEMORY_LIMIT", "2Gi"),
			CPURequest:    getEnv("SCANNER_CPU_REQUEST", "500m"),
			CPULimit:      getEnv("SCANNER_CPU_LIMIT", "2"),
		},
		EventLog: EventLogConfig{
			Address: getEnv("EVENTLOG_ADDRESS", "rbd-api-api-inner.rbd-system.svc.cluster.local:6366"),
		},
	}

	if err := cfg.Validate(); err != nil {
		return nil, err
	}

	return cfg, nil
}

func (c *Config) Validate() error {
	if c.SonarQube.URL == "" {
		return fmt.Errorf("SONARQUBE_HOST is required")
	}
	if c.SonarQube.Token == "" {
		return fmt.Errorf("SONARQUBE_TOKEN is required")
	}
	if c.Database.Type != "sqlite" && c.Database.Type != "mysql" && c.Database.Type != "postgres" {
		return fmt.Errorf("DB_TYPE must be one of: sqlite, mysql, postgres")
	}
	if c.MQ.Address == "" {
		return fmt.Errorf("MQ_ADDRESS is required")
	}
	if c.MQ.Topic == "" {
		return fmt.Errorf("MQ_TOPIC is required")
	}
	if c.Source.BaseDir == "" {
		return fmt.Errorf("SOURCE_BASE_DIR is required")
	}
	return nil
}

func getEnv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func getEnvInt(key string, defaultValue int) int {
	if value := os.Getenv(key); value != "" {
		var intValue int
		if _, err := fmt.Sscanf(value, "%d", &intValue); err == nil {
			return intValue
		}
	}
	return defaultValue
}

func getEnvBool(key string, defaultValue bool) bool {
	if value := os.Getenv(key); value != "" {
		return value == "true" || value == "1"
	}
	return defaultValue
}

// getCurrentNamespace returns the current Kubernetes namespace
// Priority: 1) K8S_NAMESPACE env var, 2) in-cluster namespace file, 3) default "rbd-system"
func getCurrentNamespace() string {
	// First check environment variable
	if ns := os.Getenv("K8S_NAMESPACE"); ns != "" {
		return ns
	}

	// Try to read namespace from service account (when running in a pod)
	const namespaceFile = "/var/run/secrets/kubernetes.io/serviceaccount/namespace"
	if data, err := os.ReadFile(namespaceFile); err == nil {
		if ns := strings.TrimSpace(string(data)); ns != "" {
			return ns
		}
	}

	// Fallback to default
	return "rbd-system"
}

// buildSonarQubeURL builds the SonarQube URL from host and port environment variables
func buildSonarQubeURL() string {
	host := os.Getenv("SONARQUBE_HOST")
	if host == "" {
		return ""
	}

	port := os.Getenv("SONARQUBE_PORT")
	if port == "" {
		port = "9000" // Default SonarQube port
	}

	// Build URL with http protocol
	return fmt.Sprintf("http://%s:%s", host, port)
}
