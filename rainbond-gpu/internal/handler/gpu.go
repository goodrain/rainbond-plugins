package handler

import (
	"context"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/config"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	"github.com/rainbond/rainbond-gpu/pkg/gpu"
	"github.com/rainbond/rainbond-gpu/pkg/prometheus"
)

var gpuCollector *gpu.Collector

// InitGPUCollector initializes the GPU collector
func InitGPUCollector() {
	client := k8s.GetClient()
	if client == nil {
		log.Println("Warning: Kubernetes client is not available")
		return
	}

	// Check if Prometheus URL is configured
	cfg := config.Get()
	if cfg != nil && cfg.Prometheus.URL != "" {
		log.Printf("Initializing GPU collector with Prometheus at %s", cfg.Prometheus.URL)
		promClient := prometheus.NewClient(cfg.Prometheus.URL)
		gpuCollector = gpu.NewCollector(client, promClient)
	} else {
		log.Println("Warning: Prometheus URL not configured. GPU collector requires Prometheus.")
		gpuCollector = gpu.NewCollector(client, nil)
	}
}

// GetGPUOverview handles GET /api/v1/gpu/overview
// Returns cluster-wide GPU resource overview including all GPU nodes and their statistics
func GetGPUOverview(c *gin.Context) {
	if gpuCollector == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "GPU collector not initialized",
		})
		return
	}

	ctx := context.Background()
	overview, err := gpuCollector.GetGPUOverview(ctx)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, overview)
}

// GetGPUNode handles GET /api/v1/gpu/nodes/:name
// Returns detailed GPU information for a specific node
func GetGPUNode(c *gin.Context) {
	nodeName := c.Param("name")

	if gpuCollector == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "GPU collector not initialized",
		})
		return
	}

	ctx := context.Background()
	nodeInfo, err := gpuCollector.GetGPUNodeInfo(ctx, nodeName)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, nodeInfo)
}

// GetGPUPods handles GET /api/v1/gpu/pods
// Returns GPU usage information for all pods in the cluster
func GetGPUPods(c *gin.Context) {
	if gpuCollector == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "GPU collector not initialized",
		})
		return
	}

	ctx := context.Background()
	podUsages, err := gpuCollector.GetPodGPUUsage(ctx)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"pods":  podUsages,
		"count": len(podUsages),
	})
}

// GetAvailableGPUTypes handles GET /api/v1/gpu/types
// Returns all GPU types available in the cluster
func GetAvailableGPUTypes(c *gin.Context) {
	if gpuCollector == nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "GPU collector not initialized",
		})
		return
	}

	ctx := context.Background()
	gpuTypes, err := gpuCollector.GetAvailableGPUTypes(ctx)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}

	// Convert map to slice for easier consumption
	types := make([]interface{}, 0, len(gpuTypes))
	for _, gpuType := range gpuTypes {
		types = append(types, gin.H{
			"resource_name":  gpuType.ResourceName,
			"vendor_name":    gpuType.VendorName,
			"total_capacity": gpuType.TotalCapacity,
			"description":    gpuType.Description,
		})
	}

	c.JSON(http.StatusOK, gin.H{
		"gpu_types": types,
		"count":     len(types),
	})
}
