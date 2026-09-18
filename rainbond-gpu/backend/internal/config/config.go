package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Server     ServerConfig     `yaml:"server"`
	Webhook    WebhookConfig    `yaml:"webhook"`
	Database   DatabaseConfig   `yaml:"database"`
	Prometheus PrometheusConfig `yaml:"prometheus"`
	Rainbond   RainbondConfig   `yaml:"rainbond"`

	webhookPortErr error
}

type ServerConfig struct {
	Host string `yaml:"host"`
	Port int    `yaml:"port"`
}

type WebhookConfig struct {
	Host       string `yaml:"host"`
	Port       int    `yaml:"port"`
	CertFile   string `yaml:"cert_file"`
	KeyFile    string `yaml:"key_file"`
	ServerName string `yaml:"server_name"`
}

type PrometheusConfig struct {
	URL string `yaml:"url"`
}

type RainbondConfig struct {
	ConsoleURL string `yaml:"console_url"`
}

type DatabaseConfig struct {
	Type   string       `yaml:"type"`
	SQLite SQLiteConfig `yaml:"sqlite"`
	MySQL  MySQLConfig  `yaml:"mysql"`
}

type SQLiteConfig struct {
	Path string `yaml:"path"`
}

type MySQLConfig struct {
	Host      string `yaml:"host"`
	Port      int    `yaml:"port"`
	User      string `yaml:"user"`
	Password  string `yaml:"password"`
	DBName    string `yaml:"dbname"`
	Charset   string `yaml:"charset"`
	ParseTime bool   `yaml:"parse_time"`
	Loc       string `yaml:"loc"`
}

var globalConfig *Config

// DefaultConfig returns default configuration
func DefaultConfig() *Config {
	webhookPort, webhookPortErr := getWebhookPort()
	return &Config{
		Server: ServerConfig{
			Host: getEnv("SERVER_HOST", "0.0.0.0"),
			Port: getEnvAsInt("SERVER_PORT", 8080),
		},
		Webhook: WebhookConfig{
			Host:       getEnv("WEBHOOK_HOST", "0.0.0.0"),
			Port:       webhookPort,
			CertFile:   getEnv("WEBHOOK_CERT_FILE", "/app/tls/tls.crt"),
			KeyFile:    getEnv("WEBHOOK_KEY_FILE", "/app/tls/tls.key"),
			ServerName: getEnv("WEBHOOK_SERVER_NAME", "rainbond-gpu.rbd-plugins.svc"),
		},
		webhookPortErr: webhookPortErr,
		Prometheus: PrometheusConfig{
			URL: getEnv("PROMETHEUS_URL", "http://rbd-monitor.rbd-system.svc.cluster.local:9999"),
		},
		Rainbond: RainbondConfig{
			ConsoleURL: getEnv("RAINBOND_CONSOLE_URL", "http://rbd-app-ui.rbd-system.svc.cluster.local:7070"),
		},
		Database: DatabaseConfig{
			Type: getEnv("DB_TYPE", "sqlite"),
			SQLite: SQLiteConfig{
				Path: getEnv("SQLITE_PATH", "./data/rainbond-gpu.db"),
			},
			MySQL: MySQLConfig{
				Host:      getEnv("MYSQL_HOST", "localhost"),
				Port:      getEnvAsInt("MYSQL_PORT", 3306),
				User:      getEnv("MYSQL_USER", "root"),
				Password:  getEnv("MYSQL_PASSWORD", ""),
				DBName:    getEnv("MYSQL_DBNAME", "rainbond_gpu"),
				Charset:   getEnv("MYSQL_CHARSET", "utf8mb4"),
				ParseTime: getEnvAsBool("MYSQL_PARSE_TIME", true),
				Loc:       getEnv("MYSQL_LOC", "Local"),
			},
		},
	}
}

// Validate checks startup configuration that cannot safely fall back.
func (c *Config) Validate() error {
	if c.webhookPortErr != nil {
		return fmt.Errorf("invalid WEBHOOK_PORT: %w", c.webhookPortErr)
	}
	if c.Webhook.Port < 1 || c.Webhook.Port > 65535 {
		return fmt.Errorf("invalid WEBHOOK_PORT %d: expected a value from 1 to 65535", c.Webhook.Port)
	}
	fields := []struct {
		name  string
		value string
	}{
		{name: "WEBHOOK_HOST", value: c.Webhook.Host},
		{name: "WEBHOOK_CERT_FILE", value: c.Webhook.CertFile},
		{name: "WEBHOOK_KEY_FILE", value: c.Webhook.KeyFile},
		{name: "WEBHOOK_SERVER_NAME", value: c.Webhook.ServerName},
	}
	for _, field := range fields {
		if strings.TrimSpace(field.value) == "" {
			return fmt.Errorf("%s must not be empty", field.name)
		}
	}
	return nil
}

// Load loads configuration from environment variables only
func Load() *Config {
	cfg := DefaultConfig()
	globalConfig = cfg
	return cfg
}

// Get returns the global config instance
func Get() *Config {
	return globalConfig
}

// Helper functions to read environment variables with defaults
func getEnv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

func getEnvAsInt(key string, defaultValue int) int {
	if value := os.Getenv(key); value != "" {
		if intValue, err := strconv.Atoi(value); err == nil {
			return intValue
		}
	}
	return defaultValue
}

func getEnvAsBool(key string, defaultValue bool) bool {
	if value := os.Getenv(key); value != "" {
		if boolValue, err := strconv.ParseBool(value); err == nil {
			return boolValue
		}
	}
	return defaultValue
}

func getWebhookPort() (int, error) {
	value, exists := os.LookupEnv("WEBHOOK_PORT")
	if !exists || value == "" {
		return 443, nil
	}
	port, err := strconv.Atoi(value)
	if err != nil {
		return 0, fmt.Errorf("must be an integer: %w", err)
	}
	return port, nil
}
