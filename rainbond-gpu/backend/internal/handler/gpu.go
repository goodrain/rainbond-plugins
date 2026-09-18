package handler

import (
	"context"
	"log"
	"net/http"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/config"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	"github.com/rainbond/rainbond-gpu/pkg/gpu"
	"github.com/rainbond/rainbond-gpu/pkg/prometheus"
	"github.com/rainbond/rainbond-gpu/pkg/rainbond"
)

var gpuCollector *gpu.Collector

type componentMetadataProvider interface {
	GetTeamAliases(ctx context.Context, authorization string) (map[string]string, error)
	GetComponentMetadata(
		ctx context.Context,
		authorization, regionName, teamName, serviceAlias string,
	) (*rainbond.ComponentMetadata, error)
}

var rainbondMetadataProvider componentMetadataProvider

// InitGPUCollector initializes the GPU collector
func InitGPUCollector() {
	cfg := config.Get()
	if cfg != nil && cfg.Rainbond.ConsoleURL != "" {
		rainbondMetadataProvider = rainbond.NewClient(cfg.Rainbond.ConsoleURL)
	}

	client := k8s.GetClient()
	if client == nil {
		log.Println("Warning: Kubernetes client is not available")
		return
	}

	// Check if Prometheus URL is configured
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

	overview, err := gpuCollector.GetGPUOverview(c.Request.Context())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": err.Error(),
		})
		return
	}
	enrichGPUOverviewMetadata(
		c.Request.Context(),
		overview,
		originalUserAuthorization(c),
		c.GetHeader("X-Region-Name"),
		rainbondMetadataProvider,
	)

	c.JSON(http.StatusOK, overview)
}

type allocationMetadataGroup struct {
	teamName     string
	serviceAlias string
	allocations  []*gpu.GPUAllocation
}

func originalUserAuthorization(c *gin.Context) string {
	authorization := c.GetHeader("X-Original-Authorization")
	if authorization != "" {
		return authorization
	}

	authorization = c.GetHeader("Authorization")
	if strings.HasPrefix(authorization, "GRJWT ") {
		return authorization
	}
	return ""
}

func enrichGPUOverviewMetadata(
	ctx context.Context,
	overview *gpu.GPUOverview,
	authorization string,
	regionName string,
	provider componentMetadataProvider,
) {
	if overview == nil || authorization == "" || regionName == "" || provider == nil {
		return
	}

	groups := make(map[string]*allocationMetadataGroup)
	for nodeIndex := range overview.Nodes {
		for cardIndex := range overview.Nodes[nodeIndex].GPUCards {
			allocations := overview.Nodes[nodeIndex].GPUCards[cardIndex].Allocations
			for allocationIndex := range allocations {
				allocation := &allocations[allocationIndex]
				if allocation.Source != gpu.AllocationSourcePlatform ||
					allocation.TeamName == "" || allocation.ComponentName == "" {
					continue
				}
				key := allocation.TeamName + "\x00" + allocation.ComponentName
				group := groups[key]
				if group == nil {
					group = &allocationMetadataGroup{
						teamName:     allocation.TeamName,
						serviceAlias: allocation.ComponentName,
					}
					groups[key] = group
				}
				group.allocations = append(group.allocations, allocation)
			}
		}
	}

	teamAliases, err := provider.GetTeamAliases(ctx, authorization)
	if err != nil {
		log.Printf("Warning: failed to resolve Rainbond team metadata: %v", err)
	} else {
		for _, group := range groups {
			for _, allocation := range group.allocations {
				teamAlias := teamAliases[allocation.TenantID]
				if teamAlias == "" {
					teamAlias = teamAliases[allocation.TeamName]
				}
				if teamAlias != "" {
					allocation.TeamAlias = teamAlias
				}
			}
		}
	}

	const maxConcurrentRequests = 8
	semaphore := make(chan struct{}, maxConcurrentRequests)
	var waitGroup sync.WaitGroup
	for _, group := range groups {
		group := group
		waitGroup.Add(1)
		go func() {
			defer waitGroup.Done()
			semaphore <- struct{}{}
			defer func() { <-semaphore }()

			metadata, err := provider.GetComponentMetadata(
				ctx,
				authorization,
				regionName,
				group.teamName,
				group.serviceAlias,
			)
			if err != nil {
				log.Printf(
					"Warning: failed to resolve Rainbond metadata for component %s/%s: %v",
					group.teamName,
					group.serviceAlias,
					err,
				)
				return
			}
			for _, allocation := range group.allocations {
				allocation.ComponentName = metadata.ComponentName
				if metadata.ApplicationName != "" {
					allocation.ApplicationName = metadata.ApplicationName
				}
			}
		}()
	}
	waitGroup.Wait()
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

	nodeInfo, err := gpuCollector.GetGPUNodeInfo(c.Request.Context(), nodeName)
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

	podUsages, err := gpuCollector.GetPodGPUUsage(c.Request.Context())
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

	gpuTypes, err := gpuCollector.GetAvailableGPUTypes(c.Request.Context())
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
