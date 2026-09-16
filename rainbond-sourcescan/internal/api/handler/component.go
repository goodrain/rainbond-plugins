package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"rainbond-sourcescan/internal/model"
	"rainbond-sourcescan/internal/service"
)

type ComponentHandler struct {
	service service.ComponentService
}

func NewComponentHandler(service service.ComponentService) *ComponentHandler {
	return &ComponentHandler{service: service}
}

type EnableScanRequest struct {
	ComponentID   string `json:"component_id" binding:"required"`
	ComponentName string `json:"component_name" binding:"required"`
}

type Response struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    interface{} `json:"data,omitempty"`
}

type ScanNotEnabledResponse struct {
	ComponentID string `json:"component_id"`
	Enabled     bool   `json:"enabled"`
}

type ComponentResponse struct {
	Enabled bool `json:"enabled"`
	*model.Component
}

type ComponentStatusResponse struct {
	Enabled bool `json:"enabled"`
	*service.ComponentStatusResult
}

func (h *ComponentHandler) EnableScan(c *gin.Context) {
	var req EnableScanRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    http.StatusBadRequest,
			Message: "Invalid request: " + err.Error(),
		})
		return
	}

	component, err := h.service.EnableScan(req.ComponentID, req.ComponentName)
	if err != nil {
		c.JSON(http.StatusInternalServerError, Response{
			Code:    http.StatusInternalServerError,
			Message: err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: "Scan enabled successfully",
		Data:    component,
	})
}

func (h *ComponentHandler) DisableScan(c *gin.Context) {
	componentID := c.Param("component_id")
	if componentID == "" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    http.StatusBadRequest,
			Message: "component_id is required",
		})
		return
	}

	if err := h.service.DisableScan(componentID); err != nil {
		c.JSON(http.StatusInternalServerError, Response{
			Code:    http.StatusInternalServerError,
			Message: err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: "Scan disabled successfully",
	})
}

func (h *ComponentHandler) GetScanStatus(c *gin.Context) {
	componentID := c.Param("component_id")
	if componentID == "" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    http.StatusBadRequest,
			Message: "component_id is required",
		})
		return
	}

	status, err := h.service.GetScanStatus(componentID)
	if err != nil {
		// Check if it's a "not found" error (scan not enabled)
		if errors.Is(err, gorm.ErrRecordNotFound) || strings.Contains(err.Error(), "not found or scan not enabled") {
			c.JSON(http.StatusOK, Response{
				Code:    http.StatusOK,
				Message: "检测未开启",
				Data: ScanNotEnabledResponse{
					ComponentID: componentID,
					Enabled:     false,
				},
			})
			return
		}

		// Other errors - return actual error message
		fmt.Printf("[ERROR] Failed to get scan status for component %s: %v\n", componentID, err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    http.StatusInternalServerError,
			Message: fmt.Sprintf("获取检测状态失败: %v", err),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: "Success",
		Data: ComponentStatusResponse{
			Enabled:                 true,
			ComponentStatusResult:   status,
		},
	})
}

func (h *ComponentHandler) GetScanResult(c *gin.Context) {
	componentID := c.Param("component_id")
	if componentID == "" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    http.StatusBadRequest,
			Message: "component_id is required",
		})
		return
	}

	result, err := h.service.GetScanResult(componentID)
	if err != nil {
		// Check if it's a "not found" error (scan not enabled)
		if errors.Is(err, gorm.ErrRecordNotFound) || strings.Contains(err.Error(), "not found or scan not enabled") {
			c.JSON(http.StatusOK, Response{
				Code:    http.StatusOK,
				Message: "检测未开启",
				Data: ScanNotEnabledResponse{
					ComponentID: componentID,
					Enabled:     false,
				},
			})
			return
		}

		// Other errors - return actual error message
		fmt.Printf("[ERROR] Failed to get scan result for component %s: %v\n", componentID, err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    http.StatusInternalServerError,
			Message: fmt.Sprintf("获取检测结果失败: %v", err),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: "Success",
		Data: ComponentResponse{
			Enabled:   true,
			Component: result,
		},
	})
}

func (h *ComponentHandler) GetScanReport(c *gin.Context) {
	componentID := c.Param("component_id")
	if componentID == "" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    http.StatusBadRequest,
			Message: "component_id is required",
		})
		return
	}

	// Get pagination parameters
	page := 1
	pageSize := 20
	if p := c.Query("page"); p != "" {
		fmt.Sscanf(p, "%d", &page)
	}
	if ps := c.Query("page_size"); ps != "" {
		fmt.Sscanf(ps, "%d", &pageSize)
	}

	report, err := h.service.GetScanReport(componentID, page, pageSize)
	if err != nil {
		// Check if it's a "not found" error (scan not enabled)
		if errors.Is(err, gorm.ErrRecordNotFound) || strings.Contains(err.Error(), "not found or scan not enabled") {
			c.JSON(http.StatusOK, Response{
				Code:    http.StatusOK,
				Message: "检测未开启",
				Data: ScanNotEnabledResponse{
					ComponentID: componentID,
					Enabled:     false,
				},
			})
			return
		}

		// Other errors - return actual error message
		fmt.Printf("[ERROR] Failed to get scan report for component %s: %v\n", componentID, err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    http.StatusInternalServerError,
			Message: fmt.Sprintf("获取检测报告失败: %v", err),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    http.StatusOK,
		Message: "Success",
		Data:    report,
	})
}
