package service

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/robfig/cron/v3"
)

// SchedulerService 定时任务调度服务
// 负责管理和执行 schedule 类型的触发器
type SchedulerService struct {
	templateRepo     *repository.WorkflowTemplateRepository
	executionService *WorkflowExecutionService
	cron             *cron.Cron
	jobs             map[uint][]cron.EntryID // 记录每个模板的 cron 任务 ID
	mu               sync.RWMutex
	ctx              context.Context
	cancel           context.CancelFunc
}

// NewSchedulerService 创建调度服务
func NewSchedulerService(
	templateRepo *repository.WorkflowTemplateRepository,
	executionService *WorkflowExecutionService,
) *SchedulerService {
	ctx, cancel := context.WithCancel(context.Background())

	// 创建 cron 调度器，支持秒级精度
	c := cron.New(cron.WithParser(workflowCronParser))

	return &SchedulerService{
		templateRepo:     templateRepo,
		executionService: executionService,
		cron:             c,
		jobs:             make(map[uint][]cron.EntryID),
		ctx:              ctx,
		cancel:           cancel,
	}
}

// Start 启动调度器
func (s *SchedulerService) Start() error {
	utils.Logger.Info("Starting scheduler service...")

	// 加载所有启用的定时触发器
	if err := s.LoadSchedules(); err != nil {
		return fmt.Errorf("failed to load schedules: %w", err)
	}

	// 启动 cron 调度器
	s.cron.Start()

	// 启动定期重新加载任务（每10分钟检查一次触发器变更）
	go s.periodicReload()

	utils.Logger.Infof("Scheduler service started with %d schedules", len(s.jobs))
	return nil
}

// Stop 停止调度器
func (s *SchedulerService) Stop() {
	utils.Logger.Info("Stopping scheduler service...")

	// 停止定期重新加载
	s.cancel()

	// 停止 cron 调度器
	ctx := s.cron.Stop()
	<-ctx.Done()

	utils.Logger.Info("Scheduler service stopped")
}

// LoadSchedules 加载所有启用的定时触发器
func (s *SchedulerService) LoadSchedules() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	// 清除现有的所有任务
	for _, entryIDs := range s.jobs {
		for _, entryID := range entryIDs {
			s.cron.Remove(entryID)
		}
	}
	s.jobs = make(map[uint][]cron.EntryID)

	// 获取所有模板
	templates, err := s.templateRepo.GetAll(s.ctx)
	if err != nil {
		return fmt.Errorf("failed to get templates: %w", err)
	}

	// 遍历每个模板，查找 schedule 类型的触发器
	scheduledCount := 0
	for _, template := range templates {
		for _, trigger := range template.Triggers {
			// 只处理启用的 schedule 类型触发器
			if trigger.Type != "schedule" || !trigger.Enabled {
				continue
			}

			// 解析 cron 表达式
			cronExpr, ok := trigger.Config["cron"].(string)
			if !ok || cronExpr == "" {
				utils.Logger.Warnf("Template %s (ID: %d) has invalid cron expression", template.Name, template.ID)
				continue
			}

			// 添加 cron 任务
			if err := s.addScheduleJob(template, cronExpr, trigger.Name); err != nil {
				utils.Logger.Errorf("Failed to add schedule for template %s: %v", template.Name, err)
				continue
			}

			scheduledCount++
			utils.Logger.Infof("Scheduled: %s - %s (cron: %s)", template.Name, trigger.Name, cronExpr)
		}
	}

	utils.Logger.Infof("Loaded %d schedule triggers", scheduledCount)
	return nil
}

// addScheduleJob 添加定时任务
func (s *SchedulerService) addScheduleJob(template model.WorkflowTemplate, cronExpr, triggerName string) error {
	// 创建任务函数
	job := func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()

		utils.Logger.Infof("Triggered scheduled workflow: %s (trigger: %s)", template.Name, triggerName)

		// 执行工作流
		_, err := s.executionService.ExecuteWorkflowWithOptions(ctx, template.UUID, &ExecuteOptions{
			TriggerType: "schedule",
			TriggeredBy: fmt.Sprintf("cron:%s", cronExpr),
		})

		if err != nil {
			utils.Logger.Errorf("Failed to execute scheduled workflow %s: %v", template.Name, err)
		} else {
			utils.Logger.Infof("Successfully triggered workflow: %s", template.Name)
		}
	}

	// 添加到 cron 调度器
	entryID, err := s.cron.AddFunc(cronExpr, job)
	if err != nil {
		return fmt.Errorf("invalid cron expression '%s': %w", cronExpr, err)
	}

	// 记录任务 ID
	s.jobs[template.ID] = append(s.jobs[template.ID], entryID)

	return nil
}

// periodicReload 定期重新加载调度任务
func (s *SchedulerService) periodicReload() {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()

	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			utils.Logger.Debug("Reloading schedules...")
			if err := s.LoadSchedules(); err != nil {
				utils.Logger.Errorf("Failed to reload schedules: %v", err)
			}
		}
	}
}

// GetScheduleStatus 获取调度器状态
func (s *SchedulerService) GetScheduleStatus() map[string]interface{} {
	s.mu.RLock()
	defer s.mu.RUnlock()

	entries := s.cron.Entries()
	schedules := make([]map[string]interface{}, 0, len(entries))

	for _, entry := range entries {
		schedules = append(schedules, map[string]interface{}{
			"id":       entry.ID,
			"next_run": entry.Next,
			"prev_run": entry.Prev,
		})
	}

	return map[string]interface{}{
		"running":        s.cron != nil,
		"schedule_count": len(entries),
		"schedules":      schedules,
	}
}
