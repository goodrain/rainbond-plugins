package handler

import (
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/goodrain/rbd-pipeline/api/internal/service"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/labstack/echo/v4"
)

// HealthCheck 健康检查接口
// GET /health
// 用于检查 API 服务的健康状态
func HealthCheck(c echo.Context) error {
	return c.JSON(http.StatusOK, map[string]interface{}{
		"status":  "healthy",
		"service": "rbd-pipeline-api",
		"version": "1.0.0",
	})
}

// ==================== 流水线模板管理接口 ====================

// CreateWorkflowTemplate 创建流水线模板（画板配置）
// POST /api/v1/workflows/templates
// 接收前端画板配置，包含流水线主体（stages）和触发器配置（triggers）
// 流水线主体存储到 workflow_templates 表
// 触发器配置解析后单独存储到 triggers 表
func CreateWorkflowTemplate(c echo.Context) error {
	var req service.CreateTemplateRequest
	if err := c.Bind(&req); err != nil {
		return utils.ErrorResponse(c, http.StatusBadRequest, "Invalid request body")
	}

	template, err := GlobalHandler.TemplateService.CreateTemplate(c.Request().Context(), &req)
	if err != nil {
		if errors.Is(err, service.ErrInvalidTemplate) {
			return utils.ErrorResponse(c, http.StatusBadRequest, err.Error())
		}
		utils.Logger.Errorf("Failed to create template: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	// 立即重新加载调度器，使新的定时触发器生效
	if err := GlobalHandler.SchedulerService.LoadSchedules(); err != nil {
		utils.Logger.Warnf("Failed to reload schedules after template creation: %v", err)
	}

	return utils.SuccessResponse(c, template)
}

// ListWorkflowTemplates 查询流水线模板列表
// GET /api/v1/workflows/templates?page=1&pageSize=20&name=关键字
// 支持分页查询和按名称筛选
// 返回模板列表，不包含 triggers（需要单独查询）
func ListWorkflowTemplates(c echo.Context) error {
	page, _ := strconv.Atoi(c.QueryParam("page"))
	pageSize, _ := strconv.Atoi(c.QueryParam("pageSize"))
	name := c.QueryParam("name")

	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 20
	}

	templates, total, err := GlobalHandler.TemplateService.ListTemplates(c.Request().Context(), page, pageSize, name)
	if err != nil {
		utils.Logger.Errorf("Failed to list templates: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	return utils.SuccessResponse(c, map[string]interface{}{
		"items":    templates,
		"total":    total,
		"page":     page,
		"pageSize": pageSize,
	})
}

// GetWorkflowTemplate 查询流水线模板详情
// GET /api/v1/workflows/templates/{uuid}
// 根据模板 UUID 查询详细信息
// 返回模板配置（stages），不包含 triggers（需要单独查询）
func GetWorkflowTemplate(c echo.Context) error {
	uuid := c.Param("uuid")

	template, err := GlobalHandler.TemplateService.GetTemplate(c.Request().Context(), uuid)
	if err != nil {
		utils.Logger.Errorf("Failed to get template: %v", err)
		return utils.ErrorResponse(c, http.StatusNotFound, "Template not found")
	}

	return utils.SuccessResponse(c, template)
}

// UpdateWorkflowTemplate 更新流水线模板（画板配置）
// PUT /api/v1/workflows/templates/{uuid}
// 更新模板主体（stages）和触发器配置（triggers）
// 会删除旧的触发器配置，重新创建新的触发器
func UpdateWorkflowTemplate(c echo.Context) error {
	uuid := c.Param("uuid")

	var req service.UpdateTemplateRequest
	if err := c.Bind(&req); err != nil {
		return utils.ErrorResponse(c, http.StatusBadRequest, "Invalid request body")
	}

	if err := GlobalHandler.TemplateService.UpdateTemplate(c.Request().Context(), uuid, &req); err != nil {
		if errors.Is(err, service.ErrInvalidTemplate) {
			return utils.ErrorResponse(c, http.StatusBadRequest, err.Error())
		}
		utils.Logger.Errorf("Failed to update template: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	// 立即重新加载调度器，使更新后的定时触发器生效
	if err := GlobalHandler.SchedulerService.LoadSchedules(); err != nil {
		utils.Logger.Warnf("Failed to reload schedules after template update: %v", err)
	}

	return utils.SuccessResponse(c, map[string]string{"message": "Template updated successfully"})
}

// DeleteWorkflowTemplate 删除流水线模板
// DELETE /api/v1/workflows/templates/{uuid}
// 软删除模板，关联的触发器会自动级联删除
func DeleteWorkflowTemplate(c echo.Context) error {
	uuid := c.Param("uuid")

	if err := GlobalHandler.TemplateService.DeleteTemplate(c.Request().Context(), uuid); err != nil {
		utils.Logger.Errorf("Failed to delete template: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	// 立即重新加载调度器，移除已删除模板的定时触发器
	if err := GlobalHandler.SchedulerService.LoadSchedules(); err != nil {
		utils.Logger.Warnf("Failed to reload schedules after template deletion: %v", err)
	}

	return utils.SuccessResponse(c, map[string]string{"message": "Template deleted successfully"})
}

// ImportWorkflowTemplate 从 YAML 导入流水线模板
// POST /api/v1/workflows/templates/import
// Content-Type: text/yaml
// 从 YAML 格式导入模板配置（包含 stages 和 triggers）
func ImportWorkflowTemplate(c echo.Context) error {
	yamlData, err := io.ReadAll(c.Request().Body)
	if err != nil {
		return utils.ErrorResponse(c, http.StatusBadRequest, "Failed to read request body")
	}

	template, err := GlobalHandler.TemplateService.ImportFromYAML(c.Request().Context(), yamlData)
	if err != nil {
		utils.Logger.Errorf("Failed to import template: %v", err)
		return utils.ErrorResponse(c, http.StatusBadRequest, err.Error())
	}

	// 立即重新加载调度器，使导入的定时触发器生效
	if err := GlobalHandler.SchedulerService.LoadSchedules(); err != nil {
		utils.Logger.Warnf("Failed to reload schedules after template import: %v", err)
	}

	return utils.SuccessResponse(c, map[string]string{"uuid": template.UUID})
}

// ExportWorkflowTemplate 导出流水线模板为 YAML
// GET /api/v1/workflows/templates/{uuid}/export
// 导出模板配置为 YAML 格式（包含 stages 和 triggers）
func ExportWorkflowTemplate(c echo.Context) error {
	uuid := c.Param("uuid")

	yamlData, err := GlobalHandler.TemplateService.ExportToYAML(c.Request().Context(), uuid)
	if err != nil {
		utils.Logger.Errorf("Failed to export template: %v", err)
		return utils.ErrorResponse(c, http.StatusNotFound, "Template not found")
	}

	c.Response().Header().Set(echo.HeaderContentType, "text/yaml")
	return c.Blob(http.StatusOK, "text/yaml", yamlData)
}

// ==================== 流水线执行管理接口 ====================

// ExecuteWorkflow 触发流水线执行（核心改造：不需要任何参数）
// POST /api/v1/workflows/templates/{uuid}/execute
// 直接从模板读取配置，创建 Kubernetes Workflow CR 资源
// 不需要传入任何请求体参数
// 返回执行 ID（与 CR 名称相同）
func ExecuteWorkflow(c echo.Context) error {
	uuid := c.Param("uuid")

	utils.Logger.Infof("ExecuteWorkflow called with UUID: %s", uuid)

	// 直接执行，不需要任何参数
	result, err := GlobalHandler.ExecutionService.ExecuteWorkflow(c.Request().Context(), uuid)
	if err != nil {
		if errors.Is(err, service.ErrInvalidTemplate) {
			return utils.ErrorResponse(c, http.StatusBadRequest, err.Error())
		}
		utils.Logger.Errorf("Failed to execute workflow (UUID: %s): %v", uuid, err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	utils.Logger.Infof("Workflow executed successfully: %s", result.ExecutionID)
	return utils.SuccessResponse(c, result)
}

// ListWorkflowExecutions 查询流水线执行历史
// GET /api/v1/workflows/templates/{uuid}/executions?page=1&pageSize=20
// 查询指定模板的执行历史记录
// 支持分页查询
func ListWorkflowExecutions(c echo.Context) error {
	uuid := c.Param("uuid")
	page, _ := strconv.Atoi(c.QueryParam("page"))
	pageSize, _ := strconv.Atoi(c.QueryParam("pageSize"))

	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 20
	}

	executions, total, err := GlobalHandler.ExecutionService.ListExecutions(c.Request().Context(), uuid, page, pageSize)
	if err != nil {
		utils.Logger.Errorf("Failed to list executions: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	return utils.SuccessResponse(c, map[string]interface{}{
		"items":    executions,
		"total":    total,
		"page":     page,
		"pageSize": pageSize,
	})
}

// GetWorkflowExecution 查询流水线执行详情
// GET /api/v1/workflows/executions/{executionId}
// 根据执行 ID（即 Workflow CR 名称）查询执行详情
// 可用于实时监控执行状态
func GetWorkflowExecution(c echo.Context) error {
	executionId := c.Param("executionId")

	execution, err := GlobalHandler.ExecutionService.GetExecution(c.Request().Context(), executionId)
	if err != nil {
		utils.Logger.Errorf("Failed to get execution: %v", err)
		return utils.ErrorResponse(c, http.StatusNotFound, "Execution not found")
	}

	return utils.SuccessResponse(c, execution)
}

// CancelWorkflowExecution 取消流水线执行
// POST /api/v1/workflows/executions/{executionId}/cancel
// 更新 Kubernetes Workflow CR 的 cancelled 字段为 true
// Operator 监听到变化后会停止执行
func CancelWorkflowExecution(c echo.Context) error {
	executionId := c.Param("executionId")

	if err := GlobalHandler.ExecutionService.CancelExecution(c.Request().Context(), executionId); err != nil {
		utils.Logger.Errorf("Failed to cancel execution: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	return utils.SuccessResponse(c, map[string]string{"message": "Execution cancelled successfully"})
}

// GetWorkflowLogs 获取流水线执行日志
// GET /api/v1/workflows/executions/{executionId}/logs
// 获取流水线执行的完整日志（非流式）
func GetWorkflowLogs(c echo.Context) error {
	executionId := c.Param("executionId")

	// 获取完整日志
	logs, err := GlobalHandler.ExecutionService.GetExecutionLogs(c.Request().Context(), executionId, false)
	if err != nil {
		utils.Logger.Errorf("Failed to get logs for execution %s: %v", executionId, err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, "Failed to retrieve logs")
	}

	return utils.SuccessResponse(c, map[string]interface{}{
		"logs": logs,
	})
}

// ==================== 触发器相关接口 ====================

// TriggerByTemplateVersion 通过模板版本触发工作流
// POST /api/v1/templates/{uuid}/trigger-by-template-version
// 检查指定模板是否有启用的 template_version 类型触发器
// 如果有，则触发执行；如果没有或未启用，则忽略
func TriggerByTemplateVersion(c echo.Context) error {
	uuid := c.Param("uuid")

	result, err := GlobalHandler.TriggerService.TriggerByTemplateVersion(c.Request().Context(), uuid)
	if err != nil {
		utils.Logger.Errorf("Failed to trigger workflow by template version (UUID: %s): %v", uuid, err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	return utils.SuccessResponse(c, result)
}

// GetSchedulerStatus 获取调度器状态
// GET /api/v1/scheduler/status
// 查询定时任务调度器的运行状态和所有定时任务
func GetSchedulerStatus(c echo.Context) error {
	status := GlobalHandler.SchedulerService.GetScheduleStatus()
	return utils.SuccessResponse(c, status)
}
