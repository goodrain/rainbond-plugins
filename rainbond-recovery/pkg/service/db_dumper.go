package service

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
)

// DBDumper 数据库转储器
type DBDumper struct {
	workDir string // 临时工作目录
}

// DBDumpOptions 数据库转储选项
type DBDumpOptions struct {
	Host       string
	Port       int
	User       string
	Password   string
	Database   string
	OutputPath string // 输出SQL文件路径(绝对路径)
}

// NewDBDumper 创建数据库转储器
func NewDBDumper(workDir string) *DBDumper {
	return &DBDumper{
		workDir: workDir,
	}
}

// DumpDatabase 执行 mysqldump 备份数据库
// 使用临时配置文件存储密码,避免命令行明文显示
func (d *DBDumper) DumpDatabase(opts *DBDumpOptions) error {
	logrus.Infof("[DBDumper] Starting mysqldump for database: %s@%s:%d/%s",
		opts.User, opts.Host, opts.Port, opts.Database)

	// 创建临时配置文件存储密码
	tmpConfigFile, err := d.createTempConfigFile(opts)
	if err != nil {
		return fmt.Errorf("failed to create temp config file: %w", err)
	}
	defer os.Remove(tmpConfigFile) // 确保删除临时文件

	// 构建 mysqldump 命令
	args := []string{
		fmt.Sprintf("--defaults-extra-file=%s", tmpConfigFile),
		"-h", opts.Host,
		"-P", fmt.Sprintf("%d", opts.Port),
		"--single-transaction",        // 使用一致性快照(InnoDB)
		"--routines",                   // 导出存储过程
		"--triggers",                   // 导出触发器
		"--events",                     // 导出事件
		"--max-allowed-packet=512M",    // 支持大数据包
		"--default-character-set=utf8mb4", // 字符集
		fmt.Sprintf("--result-file=%s", opts.OutputPath), // 输出文件
		opts.Database,
	}

	cmd := exec.Command("mysqldump", args...)

	// 捕获标准错误输出(用于进度跟踪和错误信息)
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return fmt.Errorf("failed to create stderr pipe: %w", err)
	}

	// 启动命令
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("failed to start mysqldump: %w", err)
	}

	// 实时读取 stderr 日志
	stderrOutput := []string{}
	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			line := scanner.Text()
			stderrOutput = append(stderrOutput, line)
			logrus.Errorf("[DBDumper] mysqldump stderr: %s", line)
		}
	}()

	// 等待命令完成
	if err := cmd.Wait(); err != nil {
		if len(stderrOutput) > 0 {
			return fmt.Errorf("mysqldump failed: %w, stderr: %s", err, strings.Join(stderrOutput, "\n"))
		}
		return fmt.Errorf("mysqldump failed: %w", err)
	}

	// 验证输出文件是否存在且不为空
	fileInfo, err := os.Stat(opts.OutputPath)
	if err != nil {
		return fmt.Errorf("output file not found: %w", err)
	}
	if fileInfo.Size() == 0 {
		return fmt.Errorf("output file is empty")
	}

	// 验证 SQL 文件完整性(检查是否包含 "Dump completed")
	if err := d.verifySQLFile(opts.OutputPath); err != nil {
		return fmt.Errorf("SQL file verification failed: %w", err)
	}

	logrus.Infof("[DBDumper] mysqldump completed successfully, file size: %d bytes", fileInfo.Size())
	return nil
}

// createTempConfigFile 创建临时配置文件存储密码
func (d *DBDumper) createTempConfigFile(opts *DBDumpOptions) (string, error) {
	// 生成唯一的临时文件名
	tmpFileName := fmt.Sprintf("my_%s.cnf", uuid.New().String()[:8])
	tmpFilePath := filepath.Join(d.workDir, tmpFileName)

	// 创建配置文件内容
	configContent := fmt.Sprintf(`[mysqldump]
user=%s
password=%s
`, opts.User, opts.Password)

	// 写入文件
	if err := os.WriteFile(tmpFilePath, []byte(configContent), 0600); err != nil {
		return "", fmt.Errorf("failed to write temp config file: %w", err)
	}

	logrus.Debugf("[DBDumper] Created temp config file: %s", tmpFilePath)
	return tmpFilePath, nil
}

// verifySQLFile 验证 SQL 文件完整性
func (d *DBDumper) verifySQLFile(filePath string) error {
	// 读取文件末尾几行,检查是否包含 "Dump completed"
	file, err := os.Open(filePath)
	if err != nil {
		return fmt.Errorf("failed to open SQL file: %w", err)
	}
	defer file.Close()

	// 读取最后 1KB 内容(足以包含结束标记)
	fileInfo, err := file.Stat()
	if err != nil {
		return fmt.Errorf("failed to stat file: %w", err)
	}

	// 如果文件小于 1KB,从头读取;否则从末尾 1KB 处读取
	readSize := int64(1024)
	offset := fileInfo.Size() - readSize
	if offset < 0 {
		offset = 0
		readSize = fileInfo.Size()
	}

	buffer := make([]byte, readSize)
	_, err = file.ReadAt(buffer, offset)
	if err != nil && err.Error() != "EOF" {
		return fmt.Errorf("failed to read file end: %w", err)
	}

	// 检查是否包含 "Dump completed" 标记
	content := string(buffer)
	if !strings.Contains(content, "Dump completed") {
		return fmt.Errorf("SQL file may be incomplete (missing 'Dump completed' marker)")
	}

	return nil
}
