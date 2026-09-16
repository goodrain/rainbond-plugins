package handler

import (
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
	"github.com/goodrain/rbd-pipeline/api/internal/service"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/goodrain/rbd-pipeline/api/pkg/k8s"
	"gorm.io/gorm"
)

// Handler 处理器容器
type Handler struct {
	TemplateService     *service.WorkflowTemplateService
	ExecutionService    *service.WorkflowExecutionService
	TriggerService      *service.TriggerService
	SchedulerService    *service.SchedulerService
	LarkService         *service.LarkService
	GrayReleaseService  service.GrayReleaseService
	RainbondService     *service.RainbondService
	ApprovalService     *service.ApprovalService
}

// NewHandler 创建处理器
func NewHandler(db *gorm.DB, k8sClient *k8s.Client, config *utils.Config) *Handler {
	// 创建 repositories
	templateRepo := repository.NewWorkflowTemplateRepository(db)
	executionRepo := repository.NewWorkflowExecutionRepository(db)
	triggerRepo := repository.NewTriggerRepository(db)
	grayReleaseRepo := repository.NewGrayReleaseRepository(db)

	// 创建 services
	templateService := service.NewWorkflowTemplateService(templateRepo, k8sClient)
	executionService := service.NewWorkflowExecutionService(executionRepo, templateRepo, k8sClient)
	// TriggerService 依赖 ExecutionService，所以需要在 executionService ���后创建
	triggerService := service.NewTriggerService(triggerRepo, templateRepo, executionService)
	// SchedulerService 依赖 ExecutionService，用于定时触发
	schedulerService := service.NewSchedulerService(templateRepo, executionService)
	// LarkService 用于飞书 API 调用
	larkService := service.NewLarkService(config)
	// GrayReleaseService 用于灰度发布管理
	grayReleaseService := service.NewGrayReleaseService(grayReleaseRepo)
	// RainbondService 用于调用 Rainbond API
	rainbondService := service.NewRainbondService(config)
	// ApprovalService 用于处理审批回调
	approvalService := service.NewApprovalService(k8sClient)

	return &Handler{
		TemplateService:     templateService,
		ExecutionService:    executionService,
		TriggerService:      triggerService,
		SchedulerService:    schedulerService,
		LarkService:         larkService,
		GrayReleaseService:  grayReleaseService,
		RainbondService:     rainbondService,
		ApprovalService:     approvalService,
	}
}

// 全局 handler 实例
var GlobalHandler *Handler

// InitHandler 初始化全局 handler
func InitHandler(db *gorm.DB, config *utils.Config) error {
	// 创建 K8s 客户端
	k8sClient, err := k8s.NewClient(
		config.Kubernetes.InCluster,
		config.Kubernetes.Kubeconfig,
		config.Kubernetes.Namespace,
	)
	if err != nil {
		return err
	}

	GlobalHandler = NewHandler(db, k8sClient, config)
	return nil
}
