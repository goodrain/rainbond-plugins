package api

import (
	"github.com/goodrain/rbd-pipeline/api/internal/api/handler"
	"github.com/goodrain/rbd-pipeline/api/internal/api/middleware"
	"github.com/labstack/echo/v4"
	echomiddleware "github.com/labstack/echo/v4/middleware"
)

// SetupRouter 配置所有路由
// 包含健康检查、流水线模板、执行管理等接口
func SetupRouter(e *echo.Echo) {
	// 全局中间件
	e.Use(echomiddleware.Recover())       // 崩溃恢复
	e.Use(middleware.CORSMiddleware())    // 跨域支持
	e.Use(middleware.LoggerMiddleware())  // 请求日志

	// 健康检查接口
	e.GET("/health", handler.HealthCheck)

	// API v1 路由组
	v1 := e.Group("/api/v1")

	// 流水线模板管理路由
	templates := v1.Group("/workflows/templates")
	{
		templates.POST("", handler.CreateWorkflowTemplate)        // 创建模板（含触发器配置）
		templates.GET("", handler.ListWorkflowTemplates)          // 查询模板列表
		templates.GET("/:uuid", handler.GetWorkflowTemplate)      // 查询模板详情
		templates.PUT("/:uuid", handler.UpdateWorkflowTemplate)   // 更新模板（含触发器配置）
		templates.DELETE("/:uuid", handler.DeleteWorkflowTemplate)// 删除模板
		templates.POST("/import", handler.ImportWorkflowTemplate) // YAML 导入
		templates.GET("/:uuid/export", handler.ExportWorkflowTemplate) // YAML 导出

		// 流水线执行相关（嵌套在模板下）
		templates.POST("/:uuid/execute", handler.ExecuteWorkflow)        // 触发执行（无参数）
		templates.GET("/:uuid/executions", handler.ListWorkflowExecutions) // 查询执行历史

		// 触发器相关
		templates.POST("/:uuid/trigger-by-template-version", handler.TriggerByTemplateVersion) // 通过模板版本触发
	}

	// 流水线执行管理路由
	executions := v1.Group("/workflows/executions")
	{
		executions.GET("/:executionId", handler.GetWorkflowExecution)        // 查询执行详情
		executions.POST("/:executionId/cancel", handler.CancelWorkflowExecution) // 取消执行
		executions.GET("/:executionId/logs", handler.GetWorkflowLogs)        // 获取日志
	}

	// 调度器管理路由
	scheduler := v1.Group("/scheduler")
	{
		scheduler.GET("/status", handler.GetSchedulerStatus) // 查询调度器状态
	}

	// 飞书集成路由
	lark := v1.Group("/lark")
	{
		lark.POST("/departments", handler.GetDepartments)                   // 获取部门列表
		lark.POST("/departments/employees", handler.GetDepartmentEmployees) // 获取部门员工列表
	}

	// Rainbon灰度发布路由
	v1.GET("/gray-releases", handler.GetGrayReleases) // 查询灰度发布列表

	// 审批回调路由
	approval := v1.Group("/approval")
	{
		approval.POST("/callback", handler.HandleApprovalCallback) // 处理审批回调
	}

}
