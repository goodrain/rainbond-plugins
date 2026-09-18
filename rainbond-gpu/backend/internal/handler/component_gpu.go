package handler

import (
	"errors"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"github.com/rainbond/rainbond-gpu/internal/service"
)

var componentGPUService *service.ComponentGPUService

type componentGPUConfigResponse struct {
	*models.ComponentGPUConfig
	GPUMemoryUsed int64 `json:"gpu_memory_used"`
}

// InitComponentGPUService initializes the component GPU service
func InitComponentGPUService() error {
	componentService := service.NewComponentGPUService()
	if err := componentService.LoadCache(); err != nil {
		return err
	}
	componentGPUService = componentService
	return nil
}

// CreateComponentGPUConfig handles POST /api/v1/components/gpu
func CreateComponentGPUConfig(c *gin.Context) {
	if componentGPUService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "component GPU service not initialized",
		})
		return
	}

	var req models.ComponentGPUConfigCreateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": err.Error(),
		})
		return
	}

	config, err := componentGPUService.CreateConfig(&req)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, models.ErrInvalidComponentGPUConfig) {
			status = http.StatusBadRequest
		}
		c.JSON(status, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusCreated, config)
}

// GetComponentGPUConfig handles GET /api/v1/components/gpu/:service_id
func GetComponentGPUConfig(c *gin.Context) {
	if componentGPUService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "component GPU service not initialized",
		})
		return
	}

	serviceID := c.Param("service_id")
	config, err := componentGPUService.GetConfig(serviceID)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{
			"error": err.Error(),
		})
		return
	}

	response := componentGPUConfigResponse{ComponentGPUConfig: config}
	if gpuCollector != nil {
		memoryUsed, usageErr := gpuCollector.GetComponentMemoryUsed(c.Request.Context(), serviceID)
		if usageErr != nil {
			log.Printf("Warning: failed to get GPU memory usage for component %s: %v", serviceID, usageErr)
		} else {
			response.GPUMemoryUsed = memoryUsed
		}
	}

	c.JSON(http.StatusOK, response)
}

// ListComponentGPUConfigs handles GET /api/v1/components/gpu
func ListComponentGPUConfigs(c *gin.Context) {
	if componentGPUService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "component GPU service not initialized",
		})
		return
	}

	configs, err := componentGPUService.ListConfigs()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"configs": configs,
		"count":   len(configs),
	})
}

// UpdateComponentGPUConfig handles PUT /api/v1/components/gpu/:service_id
func UpdateComponentGPUConfig(c *gin.Context) {
	if componentGPUService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "component GPU service not initialized",
		})
		return
	}

	serviceID := c.Param("service_id")

	var req models.ComponentGPUConfigUpdateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": err.Error(),
		})
		return
	}

	config, err := componentGPUService.UpdateConfig(serviceID, &req)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, models.ErrInvalidComponentGPUConfig) {
			status = http.StatusBadRequest
		}
		c.JSON(status, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, config)
}

// DeleteComponentGPUConfig handles DELETE /api/v1/components/gpu/:service_id
func DeleteComponentGPUConfig(c *gin.Context) {
	if componentGPUService == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "component GPU service not initialized",
		})
		return
	}

	serviceID := c.Param("service_id")
	if err := componentGPUService.DeleteConfig(serviceID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"message": "config deleted successfully",
	})
}

// GetComponentGPUService returns the component GPU service instance
func GetComponentGPUService() *service.ComponentGPUService {
	return componentGPUService
}

// GetComponentGPUConfigCache returns the preloaded component GPU config cache.
func GetComponentGPUConfigCache() *service.ComponentGPUConfigCache {
	if componentGPUService == nil {
		return nil
	}
	return componentGPUService.Cache()
}
