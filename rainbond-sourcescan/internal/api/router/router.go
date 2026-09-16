package router

import (
	"github.com/gin-gonic/gin"
	"rainbond-sourcescan/internal/api/handler"
)

func SetupRouter(componentHandler *handler.ComponentHandler) *gin.Engine {
	r := gin.Default()

	// Health check
	r.GET("/health", func(c *gin.Context) {
		c.JSON(200, gin.H{
			"status": "ok",
		})
	})

	// API v1
	v1 := r.Group("/api/v1")
	{
		components := v1.Group("/components")
		{
			// Enable scan (create record)
			components.POST("", componentHandler.EnableScan)

			// Get scan status for specific component
			components.GET("/:component_id/status", componentHandler.GetScanStatus)

			// Get scan report for specific component
			components.GET("/:component_id/report", componentHandler.GetScanReport)

			// Get scan result for specific component
			components.GET("/:component_id", componentHandler.GetScanResult)

			// Disable scan (delete record)
			components.DELETE("/:component_id", componentHandler.DisableScan)
		}
	}

	return r
}
