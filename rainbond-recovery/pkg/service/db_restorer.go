package service

import (
	"bufio"
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	_ "github.com/go-sql-driver/mysql"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
)

// DBRestorer 数据库恢复器
type DBRestorer struct {
	workDir string
}

// DBRestoreOptions 数据库恢复选项
type DBRestoreOptions struct {
	Host         string
	Port         int
	User         string
	Password     string
	Database     string
	SQLFilePath  string // 输入SQL文件路径(绝对路径)
	DropDatabase bool   // 是否先删除数据库
}

// NewDBRestorer 创建数据库恢复器
func NewDBRestorer(workDir string) *DBRestorer {
	return &DBRestorer{
		workDir: workDir,
	}
}

// RestoreDatabase 执行 mysql 导入恢复数据库
func (r *DBRestorer) RestoreDatabase(opts *DBRestoreOptions) error {
	logrus.Infof("[DBRestorer] Starting database restore for: %s@%s:%d/%s",
		opts.User, opts.Host, opts.Port, opts.Database)

	// 验证 SQL 文件存在
	if _, err := os.Stat(opts.SQLFilePath); os.IsNotExist(err) {
		return fmt.Errorf("SQL file not found: %s", opts.SQLFilePath)
	}

	// Step 1: 清理数据库(如果需要)
	if opts.DropDatabase {
		if err := r.dropAndCreateDatabase(opts); err != nil {
			return fmt.Errorf("failed to drop and create database: %w", err)
		}
	}

	// Step 2: 导入 SQL 文件
	if err := r.importSQL(opts); err != nil {
		return fmt.Errorf("failed to import SQL: %w", err)
	}

	// Step 3: 验证恢复(可选)
	if err := r.verifyRestore(opts); err != nil {
		logrus.Warnf("[DBRestorer] Restore verification warning: %v", err)
	}

	logrus.Infof("[DBRestorer] Database restore completed successfully: %s", opts.Database)
	return nil
}

// dropAndCreateDatabase 删除并重建数据库
func (r *DBRestorer) dropAndCreateDatabase(opts *DBRestoreOptions) error {
	logrus.Infof("[DBRestorer] Dropping and recreating database: %s", opts.Database)

	// Step 1: 先强制断开所有连接到该数据库的会话
	if err := r.killDatabaseConnections(opts); err != nil {
		logrus.Warnf("[DBRestorer] Failed to kill database connections (non-critical): %v", err)
	}

	// 创建临时配置文件
	tmpConfigFile, err := r.createTempConfigFile(opts)
	if err != nil {
		return fmt.Errorf("failed to create temp config file: %w", err)
	}
	defer os.Remove(tmpConfigFile)

	// 执行 SQL 命令: DROP DATABASE IF EXISTS + CREATE DATABASE
	sqlCmd := fmt.Sprintf("DROP DATABASE IF EXISTS `%s`; CREATE DATABASE `%s` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",
		opts.Database, opts.Database)

	args := []string{
		fmt.Sprintf("--defaults-extra-file=%s", tmpConfigFile),
		"-h", opts.Host,
		"-P", fmt.Sprintf("%d", opts.Port),
		"-e", sqlCmd,
	}

	cmd := exec.Command("mysql", args...)

	// 捕获输出
	output, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("failed to drop/create database: %w, output: %s", err, string(output))
	}

	logrus.Infof("[DBRestorer] Database dropped and recreated: %s", opts.Database)
	return nil
}

// importSQL 导入 SQL 文件
func (r *DBRestorer) importSQL(opts *DBRestoreOptions) error {
	logrus.Infof("[DBRestorer] Importing SQL file: %s", opts.SQLFilePath)

	// 创建临时配置文件
	tmpConfigFile, err := r.createTempConfigFile(opts)
	if err != nil {
		return fmt.Errorf("failed to create temp config file: %w", err)
	}
	defer os.Remove(tmpConfigFile)

	// 打开 SQL 文件
	sqlFile, err := os.Open(opts.SQLFilePath)
	if err != nil {
		return fmt.Errorf("failed to open SQL file: %w", err)
	}
	defer sqlFile.Close()

	// 构建 mysql 命令
	args := []string{
		fmt.Sprintf("--defaults-extra-file=%s", tmpConfigFile),
		"-h", opts.Host,
		"-P", fmt.Sprintf("%d", opts.Port),
		"--max-allowed-packet=512M",
		"--default-character-set=utf8mb4",
		opts.Database,
	}

	cmd := exec.Command("mysql", args...)
	cmd.Stdin = sqlFile

	// 捕获标准错误输出
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return fmt.Errorf("failed to create stderr pipe: %w", err)
	}

	// 启动命令
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start mysql import: %w", err)
	}

	// 实时读取 stderr 日志
	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			line := scanner.Text()
			logrus.Debugf("[DBRestorer] mysql: %s", line)
		}
	}()

	// 等待命令完成
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("mysql import failed: %w", err)
	}

	logrus.Infof("[DBRestorer] SQL import completed successfully")
	return nil
}

// verifyRestore 验证恢复完整性
func (r *DBRestorer) verifyRestore(opts *DBRestoreOptions) error {
	// 连接数据库并查询表数量
	dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=True&loc=Local",
		opts.User, opts.Password, opts.Host, opts.Port, opts.Database)

	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return fmt.Errorf("failed to connect to database: %w", err)
	}
	defer db.Close()

	// 查询表数量
	var tableCount int
	err = db.QueryRow("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = ?", opts.Database).Scan(&tableCount)
	if err != nil {
		return fmt.Errorf("failed to query table count: %w", err)
	}

	logrus.Infof("[DBRestorer] Restore verification: %d tables found in database %s", tableCount, opts.Database)

	if tableCount == 0 {
		return fmt.Errorf("no tables found in restored database")
	}

	return nil
}

// killDatabaseConnections 强制断开所有连接到指定数据库的会话
func (r *DBRestorer) killDatabaseConnections(opts *DBRestoreOptions) error {
	logrus.Infof("[DBRestorer] Killing all connections to database: %s", opts.Database)

	// 连接到 MySQL（不指定数据库）
	dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/?charset=utf8mb4&parseTime=True&loc=Local",
		opts.User, opts.Password, opts.Host, opts.Port)

	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return fmt.Errorf("failed to connect to MySQL: %w", err)
	}
	defer db.Close()

	// 查询所有连接到目标数据库的进程ID
	query := "SELECT id FROM information_schema.processlist WHERE db = ? AND id != CONNECTION_ID()"
	rows, err := db.Query(query, opts.Database)
	if err != nil {
		return fmt.Errorf("failed to query processlist: %w", err)
	}
	defer rows.Close()

	// 收集进程ID
	var processIDs []int
	for rows.Next() {
		var id int
		if err := rows.Scan(&id); err != nil {
			logrus.Warnf("[DBRestorer] Failed to scan process ID: %v", err)
			continue
		}
		processIDs = append(processIDs, id)
	}

	if len(processIDs) == 0 {
		logrus.Info("[DBRestorer] No active connections found")
		return nil
	}

	logrus.Infof("[DBRestorer] Found %d active connections, killing them...", len(processIDs))

	// 终止每个进程
	killedCount := 0
	for _, id := range processIDs {
		killCmd := fmt.Sprintf("KILL %d", id)
		if _, err := db.Exec(killCmd); err != nil {
			logrus.Warnf("[DBRestorer] Failed to kill process %d: %v", id, err)
		} else {
			killedCount++
			logrus.Debugf("[DBRestorer] Killed connection: %d", id)
		}
	}

	logrus.Infof("[DBRestorer] Killed %d/%d connections", killedCount, len(processIDs))
	return nil
}

// createTempConfigFile 创建临时配置文件存储密码
func (r *DBRestorer) createTempConfigFile(opts *DBRestoreOptions) (string, error) {
	// 生成唯一的临时文件名
	tmpFileName := fmt.Sprintf("my_%s.cnf", uuid.New().String()[:8])
	tmpFilePath := filepath.Join(r.workDir, tmpFileName)

	// 创建配置文件内容
	configContent := fmt.Sprintf(`[mysql]
user=%s
password=%s

[mysqldump]
user=%s
password=%s
`, opts.User, opts.Password, opts.User, opts.Password)

	// 写入文件
	if err := os.WriteFile(tmpFilePath, []byte(configContent), 0600); err != nil {
		return "", fmt.Errorf("failed to write temp config file: %w", err)
	}

	logrus.Debugf("[DBRestorer] Created temp config file: %s", tmpFilePath)
	return tmpFilePath, nil
}
