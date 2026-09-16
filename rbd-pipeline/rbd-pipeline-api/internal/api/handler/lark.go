package handler

import (
	"net/http"

	"github.com/goodrain/rbd-pipeline/api/internal/service"
	"github.com/labstack/echo/v4"
	"github.com/sirupsen/logrus"
)

// GetDepartmentEmployees 获取部门员工列表
// @Summary 获取部门员工列表
// @Description 通过飞书 API 获取指定部门下的员工列表
// @Tags lark
// @Accept json
// @Produce json
// @Param request body service.GetDepartmentEmployeesRequest true "查询参数"
// @Success 200 {object} service.EmployeeFilterResponse "员工列表"
// @Failure 400 {object} map[string]interface{} "请求参数错误"
// @Failure 500 {object} map[string]interface{} "服务器错误"
// @Router /api/v1/lark/departments/employees [post]
func GetDepartmentEmployees(c echo.Context) error {
	// 检查 LarkService 是否已初始化
	if GlobalHandler.LarkService == nil {
		logrus.Error("LarkService is not initialized")
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{
			"error": "Lark service is not configured",
		})
	}

	// 解析请求参数
	var req service.GetDepartmentEmployeesRequest
	if err := c.Bind(&req); err != nil {
		logrus.Errorf("Failed to bind request: %v", err)
		return c.JSON(http.StatusBadRequest, map[string]interface{}{
			"error": "Invalid request parameters",
		})
	}

	// 验证必填参数
	if req.DepartmentID == "" {
		return c.JSON(http.StatusBadRequest, map[string]interface{}{
			"error": "department_id is required",
		})
	}

	// 调用服务获取员工列表
	resp, err := GlobalHandler.LarkService.GetDepartmentEmployees(c.Request().Context(), &req)
	if err != nil {
		logrus.Errorf("Failed to get department employees: %v", err)
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{
			"error": err.Error(),
		})
	}

	return c.JSON(http.StatusOK, resp)
}

// GetDepartments 获取部门列表
// @Summary 获取部门列表
// @Description 通过飞书 API 获取部门列表
// @Tags lark
// @Accept json
// @Produce json
// @Param request body service.GetDepartmentsRequest true "查询参数"
// @Success 200 {object} service.DepartmentFilterResponse "部门列表"
// @Failure 400 {object} map[string]interface{} "请求参数错误"
// @Failure 500 {object} map[string]interface{} "服务器错误"
// @Router /api/v1/lark/departments [post]
func GetDepartments(c echo.Context) error {
	// 检查 LarkService 是否已初始化
	if GlobalHandler.LarkService == nil {
		logrus.Error("LarkService is not initialized")
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{
			"error": "Lark service is not configured",
		})
	}

	// 解析请求参数
	var req service.GetDepartmentsRequest
	if err := c.Bind(&req); err != nil {
		logrus.Errorf("Failed to bind request: %v", err)
		return c.JSON(http.StatusBadRequest, map[string]interface{}{
			"error": "Invalid request parameters",
		})
	}

	// 调用服务获取部门列表
	resp, err := GlobalHandler.LarkService.GetDepartments(c.Request().Context(), &req)
	if err != nil {
		logrus.Errorf("Failed to get departments: %v", err)
		return c.JSON(http.StatusInternalServerError, map[string]interface{}{
			"error": err.Error(),
		})
	}

	return c.JSON(http.StatusOK, resp)
}
