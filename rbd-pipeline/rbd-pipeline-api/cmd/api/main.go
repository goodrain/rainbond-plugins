package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/goodrain/rbd-pipeline/api/internal/api"
	"github.com/goodrain/rbd-pipeline/api/internal/api/handler"
	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/labstack/echo/v4"
)

func main() {
	// Load configuration from environment variables
	config, err := utils.LoadConfig()
	if err != nil {
		fmt.Printf("Failed to load config: %v\n", err)
		os.Exit(1)
	}

	// Initialize logger
	logger := utils.InitLogger(config)
	logger.Info("Starting rbd-pipeline API service")
	logger.Infof("Configuration loaded:")
	logger.Infof("  Server Port: %d", config.Server.Port)
	logger.Infof("  Server Mode: %s", config.Server.Mode)
	logger.Infof("  Database Driver: %s", config.Database.Driver)
	if config.Database.Driver == "sqlite" || config.Database.Driver == "sqlite3" {
		logger.Infof("  Database File: %s", config.Database.Database)
	} else {
		logger.Infof("  Database Host: %s:%d", config.Database.Host, config.Database.Port)
		logger.Infof("  Database Name: %s", config.Database.Database)
	}
	logger.Infof("  Kubernetes In-Cluster: %t", config.Kubernetes.InCluster)
	logger.Infof("  Kubernetes Namespace: %s", config.Kubernetes.Namespace)

	// Initialize database
	db, err := utils.InitDatabase(config)
	if err != nil {
		logger.Fatalf("Failed to initialize database: %v", err)
	}

	// Auto migrate database tables
	logger.Info("Running database migrations...")
	if err := db.AutoMigrate(
		&model.WorkflowTemplate{},
		&model.WorkflowExecution{},
		&model.GrayRelease{},
	); err != nil {
		logger.Fatalf("Failed to migrate database: %v", err)
	}
	logger.Info("Database migrations completed")

	// Initialize handlers
	if err := handler.InitHandler(db, config); err != nil {
		logger.Fatalf("Failed to initialize handlers: %v", err)
	}
	logger.Info("Handlers initialized")

	// Start scheduler service
	if err := handler.GlobalHandler.SchedulerService.Start(); err != nil {
		logger.Fatalf("Failed to start scheduler service: %v", err)
	}
	logger.Info("Scheduler service started")

	// Create Echo instance
	e := echo.New()
	e.HideBanner = true
	e.HidePort = true

	// Setup routes
	api.SetupRouter(e)

	// Start server in a goroutine
	go func() {
		addr := fmt.Sprintf(":%d", config.Server.Port)
		logger.Infof("Server starting on %s", addr)
		if err := e.Start(addr); err != nil {
			logger.Fatalf("Failed to start server: %v", err)
		}
	}()

	// Wait for interrupt signal to gracefully shutdown the server
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, os.Interrupt, syscall.SIGTERM)
	<-quit

	logger.Info("Shutting down server...")

	// Stop scheduler service
	handler.GlobalHandler.SchedulerService.Stop()

	// Close HTTP server
	if err := e.Close(); err != nil {
		logger.Errorf("Error during shutdown: %v", err)
	}
	logger.Info("Server stopped")
}
