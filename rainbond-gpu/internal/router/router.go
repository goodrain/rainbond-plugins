package router

import (
	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/handler"
)

// SetupRouter sets up the HTTP routes
func SetupRouter() *gin.Engine {
	router := gin.Default()

	// Health check endpoint
	router.GET("/health", func(c *gin.Context) {
		c.JSON(200, gin.H{
			"status": "ok",
		})
	})

	// API v1 routes
	v1 := router.Group("/api/v1")
	{
		// Node routes
		nodes := v1.Group("/nodes")
		{
			nodes.GET("", handler.GetNodes)
			nodes.GET("/:name", handler.GetNode)
		}

		// Namespace routes
		namespaces := v1.Group("/namespaces")
		{
			namespaces.GET("", handler.GetNamespaces)
			namespaces.GET("/:name", handler.GetNamespace)
		}

		// GPU routes
		gpuRoutes := v1.Group("/gpu")
		{
			gpuRoutes.GET("/overview", handler.GetGPUOverview)
			gpuRoutes.GET("/nodes/:name", handler.GetGPUNode)
			gpuRoutes.GET("/pods", handler.GetGPUPods)
			gpuRoutes.GET("/types", handler.GetAvailableGPUTypes)
		}

		// GPU Quota routes
		quotas := v1.Group("/quotas")
		{
			quotas.POST("", handler.CreateQuota)
			quotas.GET("", handler.ListQuotas)
			quotas.GET("/usage", handler.ListQuotaUsages)
			quotas.GET("/rainbond", handler.ListRainbondNamespaceQuotas)
			quotas.GET("/namespace/:namespace", handler.GetQuota)
			quotas.PUT("/namespace/:namespace", handler.UpdateQuota)
			quotas.DELETE("/namespace/:namespace", handler.DeleteQuota)
			quotas.GET("/namespace/:namespace/usage", handler.GetQuotaUsage)
		}

		// Component GPU Configuration routes
		components := v1.Group("/components/gpu")
		{
			components.POST("", handler.CreateComponentGPUConfig)
			components.GET("", handler.ListComponentGPUConfigs)
			components.GET("/:service_id", handler.GetComponentGPUConfig)
			components.PUT("/:service_id", handler.UpdateComponentGPUConfig)
			components.DELETE("/:service_id", handler.DeleteComponentGPUConfig)
		}
	}

	return router
}
