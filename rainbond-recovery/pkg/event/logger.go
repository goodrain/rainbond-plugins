package event

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/sirupsen/logrus"
)

// EventLogger 事件日志接口
type EventLogger interface {
	// Info 记录信息日志
	Info(step, message string, metadata map[string]string)
	// Error 记录错误日志
	Error(step, message string, metadata map[string]string)
	// Debug 记录调试日志
	Debug(step, message string, metadata map[string]string)
	// Warning 记录警告日志
	Warning(step, message string, metadata map[string]string)
	// EventID 获取事件ID
	EventID() string
	// GetLogs 获取所有日志
	GetLogs() []*LogEntry
	// CreateTime 获取创建时间
	CreateTime() time.Time
}

// LogEntry 日志条目
type LogEntry struct {
	EventID   string            `json:"event_id"`
	Step      string            `json:"step"`       // 步骤名称
	Level     string            `json:"level"`      // 日志级别: info/error/debug/warning
	Message   string            `json:"message"`    // 日志消息
	Metadata  map[string]string `json:"metadata"`   // 附加元数据
	Timestamp time.Time         `json:"timestamp"`  // 时间戳
}

// logger EventLogger实现
type logger struct {
	eventID    string
	logs       []*LogEntry
	createTime time.Time
	mu         sync.RWMutex
	dbManager  *db.Manager // 数据库管理器
}

// NewLogger 创建新的事件日志记录器
func NewLogger(eventID string, dbManager *db.Manager) EventLogger {
	return &logger{
		eventID:    eventID,
		logs:       make([]*LogEntry, 0, 100),
		createTime: time.Now(),
		dbManager:  dbManager,
	}
}

// EventID 获取事件ID
func (l *logger) EventID() string {
	return l.eventID
}

// CreateTime 获取创建时间
func (l *logger) CreateTime() time.Time {
	return l.createTime
}

// GetLogs 获取所有日志（实时查询，从内存读取）
func (l *logger) GetLogs() []*LogEntry {
	l.mu.RLock()
	defer l.mu.RUnlock()

	// 返回副本，避免外部修改
	logs := make([]*LogEntry, len(l.logs))
	copy(logs, l.logs)
	return logs
}

// GetLogsFromDB 从数据库获取日志（用于历史查询）
func (l *logger) GetLogsFromDB() []*LogEntry {
	if l.dbManager != nil {
		if pluginDB := l.dbManager.GetPluginDB(); pluginDB != nil {
			var eventLogs []models.EventLog
			if err := pluginDB.Where("event_id = ?", l.eventID).
				Order("timestamp ASC").
				Find(&eventLogs).Error; err != nil {
				logrus.Warnf("Failed to load logs from database for event %s: %v", l.eventID, err)
				return nil
			}

			// 转换为 LogEntry
			logs := make([]*LogEntry, 0, len(eventLogs))
			for _, eventLog := range eventLogs {
				entry := &LogEntry{
					EventID:   eventLog.EventID,
					Step:      eventLog.Step,
					Level:     eventLog.Level,
					Message:   eventLog.Message,
					Timestamp: eventLog.Timestamp,
				}

				// 解析 Metadata
				if eventLog.Metadata != "" {
					var metadata map[string]string
					if err := json.Unmarshal([]byte(eventLog.Metadata), &metadata); err == nil {
						entry.Metadata = metadata
					}
				}

				logs = append(logs, entry)
			}

			return logs
		}
	}

	return nil
}

// Info 记录信息日志
func (l *logger) Info(step, message string, metadata map[string]string) {
	l.log("info", step, message, metadata)
}

// Error 记录错误日志
func (l *logger) Error(step, message string, metadata map[string]string) {
	l.log("error", step, message, metadata)
}

// Debug 记录调试日志
func (l *logger) Debug(step, message string, metadata map[string]string) {
	l.log("debug", step, message, metadata)
}

// Warning 记录警告日志
func (l *logger) Warning(step, message string, metadata map[string]string) {
	l.log("warning", step, message, metadata)
}

// log 内部日志记录方法
func (l *logger) log(level, step, message string, metadata map[string]string) {
	entry := &LogEntry{
		EventID:   l.eventID,
		Step:      step,
		Level:     level,
		Message:   message,
		Metadata:  metadata,
		Timestamp: time.Now(),
	}

	// 添加到内存（用于快速访问）
	l.mu.Lock()
	l.logs = append(l.logs, entry)
	l.mu.Unlock()

	// 持久化到数据库
	if l.dbManager != nil {
		go l.persistToDatabase(entry) // 异步写入，避免阻塞
	}

	// 同时输出到标准日志
	logrus.WithFields(logrus.Fields{
		"event_id": l.eventID,
		"step":     step,
		"level":    level,
	}).Info(message)
}

// persistToDatabase 持久化日志到数据库
func (l *logger) persistToDatabase(entry *LogEntry) {
	if pluginDB := l.dbManager.GetPluginDB(); pluginDB != nil {
		// 序列化 Metadata
		var metadataJSON string
		if entry.Metadata != nil && len(entry.Metadata) > 0 {
			if data, err := json.Marshal(entry.Metadata); err == nil {
				metadataJSON = string(data)
			}
		}

		eventLog := &models.EventLog{
			EventID:   entry.EventID,
			Step:      entry.Step,
			Level:     entry.Level,
			Message:   entry.Message,
			Metadata:  metadataJSON,
			Timestamp: entry.Timestamp,
		}

		if err := pluginDB.Create(eventLog).Error; err != nil {
			logrus.Warnf("Failed to persist log to database: %v", err)
		}
	}
}

// LoggerManager 日志管理器
type LoggerManager struct {
	loggers   map[string]EventLogger
	mu        sync.RWMutex
	ctx       context.Context
	cancel    context.CancelFunc
	dbManager *db.Manager // 数据库管理器
}

var (
	defaultManager *LoggerManager
	managerOnce    sync.Once
)

// GetLoggerManager 获取日志管理器单例
func GetLoggerManager() *LoggerManager {
	return GetLoggerManagerWithDB(nil)
}

// GetLoggerManagerWithDB 获取日志管理器单例（带数据库支持）
func GetLoggerManagerWithDB(dbManager *db.Manager) *LoggerManager {
	managerOnce.Do(func() {
		ctx, cancel := context.WithCancel(context.Background())
		defaultManager = &LoggerManager{
			loggers:   make(map[string]EventLogger),
			ctx:       ctx,
			cancel:    cancel,
			dbManager: dbManager,
		}
		// 启动后台GC
		go defaultManager.gc()

		if dbManager != nil {
			logrus.Info("LoggerManager initialized with database persistence")
		} else {
			logrus.Info("LoggerManager initialized (memory-only mode)")
		}
	})
	return defaultManager
}

// GetLogger 获取或创建日志记录器
func (m *LoggerManager) GetLogger(eventID string) EventLogger {
	if eventID == "" {
		eventID = "system"
	}

	m.mu.RLock()
	logger, exists := m.loggers[eventID]
	m.mu.RUnlock()

	if exists {
		return logger
	}

	// 创建新的logger
	m.mu.Lock()
	defer m.mu.Unlock()

	// 双重检查
	if logger, exists := m.loggers[eventID]; exists {
		return logger
	}

	logger = NewLogger(eventID, m.dbManager)
	m.loggers[eventID] = logger

	logrus.Infof("Created event logger: %s", eventID)

	return logger
}

// ReleaseLogger 释放日志记录器
func (m *LoggerManager) ReleaseLogger(eventID string) {
	m.mu.Lock()
	defer m.mu.Unlock()

	delete(m.loggers, eventID)
	logrus.Infof("Released event logger: %s", eventID)
}

// GetLogsByEventID 根据事件ID查询日志（智能选择内存或数据库）
func (m *LoggerManager) GetLogsByEventID(eventID string) ([]*LogEntry, error) {
	m.mu.RLock()
	logger, exists := m.loggers[eventID]
	m.mu.RUnlock()

	// 如果 logger 在内存中，直接返回内存日志（实时）
	if exists {
		return logger.GetLogs(), nil
	}

	// logger 不在内存中，尝试从数据库加载（历史日志）
	if m.dbManager != nil {
		if pluginDB := m.dbManager.GetPluginDB(); pluginDB != nil {
			var eventLogs []models.EventLog
			if err := pluginDB.Where("event_id = ?", eventID).
				Order("timestamp ASC").
				Find(&eventLogs).Error; err != nil {
				return nil, fmt.Errorf("event logger not found and failed to load from database: %w", err)
			}

			if len(eventLogs) == 0 {
				return nil, fmt.Errorf("event logger not found: %s", eventID)
			}

			// 转换为 LogEntry
			logs := make([]*LogEntry, 0, len(eventLogs))
			for _, eventLog := range eventLogs {
				entry := &LogEntry{
					EventID:   eventLog.EventID,
					Step:      eventLog.Step,
					Level:     eventLog.Level,
					Message:   eventLog.Message,
					Timestamp: eventLog.Timestamp,
				}

				// 解析 Metadata
				if eventLog.Metadata != "" {
					var metadata map[string]string
					if err := json.Unmarshal([]byte(eventLog.Metadata), &metadata); err == nil {
						entry.Metadata = metadata
					}
				}

				logs = append(logs, entry)
			}

			logrus.Debugf("Loaded %d logs from database for event %s", len(logs), eventID)
			return logs, nil
		}
	}

	return nil, fmt.Errorf("event logger not found: %s", eventID)
}

// ListLoggers 列出所有日志记录器
func (m *LoggerManager) ListLoggers() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()

	eventIDs := make([]string, 0, len(m.loggers))
	for eventID := range m.loggers {
		eventIDs = append(eventIDs, eventID)
	}

	return eventIDs
}

// QueryLogs 查询日志（支持过滤）
type LogQueryOptions struct {
	EventID   string   // 事件ID（必须）
	Levels    []string // 日志级别过滤
	Steps     []string // 步骤过滤
	StartTime *time.Time // 开始时间
	EndTime   *time.Time // 结束时间
	Limit     int      // 返回数量限制
}

// QueryLogs 查询日志
func (m *LoggerManager) QueryLogs(opts LogQueryOptions) ([]*LogEntry, error) {
	if opts.EventID == "" {
		return nil, fmt.Errorf("event_id is required")
	}

	logs, err := m.GetLogsByEventID(opts.EventID)
	if err != nil {
		return nil, err
	}

	// 过滤
	filtered := make([]*LogEntry, 0)
	for _, log := range logs {
		// 级别过滤
		if len(opts.Levels) > 0 {
			matched := false
			for _, level := range opts.Levels {
				if log.Level == level {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}

		// 步骤过滤
		if len(opts.Steps) > 0 {
			matched := false
			for _, step := range opts.Steps {
				if log.Step == step {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}

		// 时间范围过滤
		if opts.StartTime != nil && log.Timestamp.Before(*opts.StartTime) {
			continue
		}
		if opts.EndTime != nil && log.Timestamp.After(*opts.EndTime) {
			continue
		}

		filtered = append(filtered, log)
	}

	// 限制数量
	if opts.Limit > 0 && len(filtered) > opts.Limit {
		filtered = filtered[:opts.Limit]
	}

	return filtered, nil
}

// GetLoggerStats 获取日志统计信息
type LoggerStats struct {
	EventID    string            `json:"event_id"`
	TotalLogs  int               `json:"total_logs"`
	CreateTime time.Time         `json:"create_time"`
	LevelCount map[string]int    `json:"level_count"` // 各级别日志数量
	StepCount  map[string]int    `json:"step_count"`  // 各步骤日志数量
	FirstLog   *time.Time        `json:"first_log"`   // 第一条日志时间
	LastLog    *time.Time        `json:"last_log"`    // 最后一条日志时间
}

// GetLoggerStats 获取日志统计
func (m *LoggerManager) GetLoggerStats(eventID string) (*LoggerStats, error) {
	m.mu.RLock()
	logger, exists := m.loggers[eventID]
	m.mu.RUnlock()

	if !exists {
		return nil, fmt.Errorf("event logger not found: %s", eventID)
	}

	logs := logger.GetLogs()

	stats := &LoggerStats{
		EventID:    eventID,
		TotalLogs:  len(logs),
		CreateTime: logger.CreateTime(),
		LevelCount: make(map[string]int),
		StepCount:  make(map[string]int),
	}

	for _, log := range logs {
		// 统计级别
		stats.LevelCount[log.Level]++

		// 统计步骤
		stats.StepCount[log.Step]++

		// 记录时间范围
		if stats.FirstLog == nil || log.Timestamp.Before(*stats.FirstLog) {
			t := log.Timestamp
			stats.FirstLog = &t
		}
		if stats.LastLog == nil || log.Timestamp.After(*stats.LastLog) {
			t := log.Timestamp
			stats.LastLog = &t
		}
	}

	return stats, nil
}

// gc 后台垃圾回收（清理长时间未使用的logger）
func (m *LoggerManager) gc() {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()

	for {
		select {
		case <-m.ctx.Done():
			return
		case <-ticker.C:
			m.performGC()
		}
	}
}

// performGC 执行垃圾回收
func (m *LoggerManager) performGC() {
	m.mu.Lock()
	defer m.mu.Unlock()

	now := time.Now()
	threshold := 30 * time.Minute // 30分钟未使用则清理

	needRelease := []string{}
	for eventID, logger := range m.loggers {
		if now.Sub(logger.CreateTime()) > threshold {
			needRelease = append(needRelease, eventID)
		}
	}

	if len(needRelease) > 0 {
		for _, eventID := range needRelease {
			delete(m.loggers, eventID)
			logrus.Infof("GC: Released event logger: %s", eventID)
		}
	}
}

// Close 关闭日志管理器
func (m *LoggerManager) Close() {
	if m.cancel != nil {
		m.cancel()
	}
	logrus.Info("LoggerManager closed")
}

// GetAllLogs 获取所有日志（用于调试）
func (m *LoggerManager) GetAllLogs() map[string][]*LogEntry {
	m.mu.RLock()
	defer m.mu.RUnlock()

	allLogs := make(map[string][]*LogEntry)
	for eventID, logger := range m.loggers {
		allLogs[eventID] = logger.GetLogs()
	}

	return allLogs
}

// ClearLogs 清空指定事件的日志
func (m *LoggerManager) ClearLogs(eventID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	oldLogger, exists := m.loggers[eventID]
	if !exists {
		return fmt.Errorf("event logger not found: %s", eventID)
	}

	// 从数据库删除日志
	if m.dbManager != nil {
		if pluginDB := m.dbManager.GetPluginDB(); pluginDB != nil {
			if err := pluginDB.Where("event_id = ?", eventID).Delete(&models.EventLog{}).Error; err != nil {
				logrus.Warnf("Failed to delete logs from database for event %s: %v", eventID, err)
			}
		}
	}

	// 创建新的logger替换旧的，保留创建时间
	createTime := oldLogger.CreateTime()
	newLogger := &logger{
		eventID:    eventID,
		logs:       make([]*LogEntry, 0, 100),
		createTime: createTime,
		dbManager:  m.dbManager,
	}
	m.loggers[eventID] = newLogger

	logrus.Infof("Cleared logs for event: %s", eventID)

	return nil
}
