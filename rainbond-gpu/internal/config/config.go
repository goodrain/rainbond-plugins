package config

import (
	"os"
	"strconv"
)

type Config struct {
	Server     ServerConfig     `yaml:"server"`
	Database   DatabaseConfig   `yaml:"database"`
	Prometheus PrometheusConfig `yaml:"prometheus"`
}

type ServerConfig struct {
	Host string `yaml:"host"`
	Port int    `yaml:"port"`
}

type PrometheusConfig struct {
	URL string `yaml:"url"`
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
	return &Config{
		Server: ServerConfig{
			Host: getEnv("SERVER_HOST", "0.0.0.0"),
			Port: getEnvAsInt("SERVER_PORT", 8080),
		},
		Prometheus: PrometheusConfig{
			URL: getEnv("PROMETHEUS_URL", "http://rbd-monitor.rbd-system.svc.cluster.local:9999"),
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
