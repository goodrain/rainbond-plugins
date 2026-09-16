package tasks

import (
	"context"

	"github.com/sirupsen/logrus"
)

// TaskExecutor 任务执行器接口
// 所有任务类型都需要实现此接口
type TaskExecutor interface {
	// Execute 执行任务
	// ctx: 上下文
	// config: 任务配置（从 Task.Config 传入）
	// 返回 error 表示任务失败
	Execute(ctx context.Context, config map[string]interface{}) error
}

// TaskConfig 任务配置基类
type TaskConfig struct {
	Logger *logrus.Logger
	// 上下文信息（用于变量替换）
	WorkflowName string // 流水线名称
	StageName    string // 阶段名称
	TaskName     string // 任务名称
}

// NewTaskConfig 创建任务配置
func NewTaskConfig(logger *logrus.Logger) TaskConfig {
	return TaskConfig{
		Logger: logger,
	}
}

// WithContext 设置任务上下文信息
func (c TaskConfig) WithContext(workflowName, stageName, taskName string) TaskConfig {
	c.WorkflowName = workflowName
	c.StageName = stageName
	c.TaskName = taskName
	return c
}
