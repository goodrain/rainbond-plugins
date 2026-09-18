package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"github.com/rainbond/rainbond-gpu/internal/service"
)

var quotaService *service.QuotaService

// InitQuotaService initializes the quota service
func InitQuotaService() {
	client := k8s.GetClient()
	if client != nil && gpuCollector != nil {
		quotaService = service.NewQuotaService(client, gpuCollector)
	}
}

// CreateQuota handles POST /api/v1/quotas
func CreateQuota(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	var req models.QuotaCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": err.Error(),
		})
		return
	}

	quota, err := quotaService.CreateQuota(&req)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusCreated, quota)
}

// GetQuota handles GET /api/v1/quotas/:namespace
func GetQuota(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	namespace := c.Param("namespace")
	quota, err := quotaService.GetQuota(namespace)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, quota)
}

// ListQuotas handles GET /api/v1/quotas
func ListQuotas(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	var enabled *bool
	if enabledStr := c.Query("enabled"); enabledStr != "" {
		val := enabledStr == "true"
		enabled = &val
	}

	quotas, err := quotaService.ListQuotas(enabled)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"quotas": quotas,
		"count":  len(quotas),
	})
}

// UpdateQuota handles PUT /api/v1/quotas/:namespace
func UpdateQuota(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	namespace := c.Param("namespace")

	var req models.QuotaUpdateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": err.Error(),
		})
		return
	}

	quota, err := quotaService.UpdateQuota(namespace, &req)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, quota)
}

// DeleteQuota handles DELETE /api/v1/quotas/:namespace
func DeleteQuota(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	namespace := c.Param("namespace")
	if err := quotaService.DeleteQuota(namespace); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"message": "quota deleted successfully",
	})
}

// GetQuotaUsage handles GET /api/v1/quotas/:namespace/usage
func GetQuotaUsage(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	namespace := c.Param("namespace")
	usage, err := quotaService.GetQuotaUsage(namespace)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, usage)
}

// ListQuotaUsages handles GET /api/v1/quotas/usage
func ListQuotaUsages(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	usages, err := quotaService.ListQuotaUsages()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"usages": usages,
		"count":  len(usages),
	})
}

// ListRainbondNamespaceQuotas handles GET /api/v1/quotas/rainbond
func ListRainbondNamespaceQuotas(c *gin.Context) {
	if quotaService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "quota service not initialized",
		})
		return
	}

	quotas, err := quotaService.ListRainbondNamespaceQuotas()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"quotas": quotas,
		"count":  len(quotas),
	})
}
