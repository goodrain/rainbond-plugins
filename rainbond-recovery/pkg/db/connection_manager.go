package db

import (
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"

	mysqlDriver "github.com/go-sql-driver/mysql"
)

// DBConnectionConfig 数据库连接配置
type DBConnectionConfig struct {
	Host     string
	Port     int
	User     string
	Password string
	Database string
}

// ExtractDBConfig 从 GORM DSN 提取数据库连接信息
// 支持格式:
//   - user:password@tcp(host:port)/database?params
//   - mysql://user:password@host:port/database?params
func ExtractDBConfig(dsn string) (*DBConnectionConfig, error) {
	if dsn == "" {
		return nil, fmt.Errorf("dsn is empty")
	}

	// 尝试解析 MySQL 标准 DSN 格式: user:password@tcp(host:port)/database?params
	if strings.Contains(dsn, "@tcp(") {
		return parseMySQLDSN(dsn)
	}

	// 尝试解析 URL 格式: mysql://user:password@host:port/database?params
	if strings.HasPrefix(dsn, "mysql://") {
		return parseMySQLURL(dsn)
	}

	return nil, fmt.Errorf("unsupported DSN format: %s", dsn)
}

// parseMySQLDSN 解析 MySQL 标准 DSN 格式
// 格式: user:password@tcp(host:port)/database?params
func parseMySQLDSN(dsn string) (*DBConnectionConfig, error) {
	cfg, err := mysqlDriver.ParseDSN(dsn)
	if err != nil {
		return nil, fmt.Errorf("invalid MySQL DSN format: %w", err)
	}

	if cfg.Net != "" && cfg.Net != "tcp" {
		return nil, fmt.Errorf("unsupported MySQL network type: %s", cfg.Net)
	}
	if cfg.User == "" || cfg.DBName == "" {
		return nil, fmt.Errorf("incomplete MySQL DSN")
	}

	addr := cfg.Addr
	if addr == "" {
		addr = "127.0.0.1:3306"
	}

	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("invalid MySQL address %q: %w", addr, err)
	}

	port, err := strconv.Atoi(portStr)
	if err != nil {
		return nil, fmt.Errorf("invalid port number: %s", portStr)
	}

	return &DBConnectionConfig{
		Host:     host,
		Port:     port,
		User:     cfg.User,
		Password: cfg.Passwd,
		Database: cfg.DBName,
	}, nil
}

// parseMySQLURL 解析 MySQL URL 格式
// 格式: mysql://user:password@host:port/database?params
func parseMySQLURL(dsn string) (*DBConnectionConfig, error) {
	u, err := url.Parse(dsn)
	if err != nil {
		return nil, fmt.Errorf("failed to parse MySQL URL: %w", err)
	}

	user := u.User.Username()
	password, _ := u.User.Password()
	host := u.Hostname()
	portStr := u.Port()
	database := strings.TrimPrefix(u.Path, "/")

	if host == "" || user == "" || database == "" {
		return nil, fmt.Errorf("incomplete MySQL URL: %s", dsn)
	}

	port := 3306 // 默认端口
	if portStr != "" {
		port, err = strconv.Atoi(portStr)
		if err != nil {
			return nil, fmt.Errorf("invalid port number: %s", portStr)
		}
	}

	return &DBConnectionConfig{
		Host:     host,
		Port:     port,
		User:     user,
		Password: password,
		Database: database,
	}, nil
}
