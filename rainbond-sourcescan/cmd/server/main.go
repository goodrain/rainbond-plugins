package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"

	"rainbond-sourcescan/internal/api/handler"
	"rainbond-sourcescan/internal/api/router"
	"rainbond-sourcescan/internal/config"
	"rainbond-sourcescan/internal/consumer"
	"rainbond-sourcescan/internal/executor"
	"rainbond-sourcescan/internal/repository"
	"rainbond-sourcescan/internal/service"
	"rainbond-sourcescan/internal/sonarqube"
	"rainbond-sourcescan/mq/client"
	"rainbond-sourcescan/pkg/database"

	"github.com/sirupsen/logrus"
)

func main() {
	// Load configuration
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("Failed to load config: %v", err)
	}

	// Log configuration (mask sensitive data)
	logrus.Infof("=== Configuration Loaded ===")
	logrus.Infof("Server Port: %s", cfg.Server.Port)
	logrus.Infof("Database Type: %s", cfg.Database.Type)
	logrus.Infof("SonarQube URL: %s", cfg.SonarQube.URL)
	if cfg.SonarQube.Token != "" {
		logrus.Infof("SonarQube Token: %s***", cfg.SonarQube.Token[:8])
	}
	logrus.Infof("MQ Address: %s", cfg.MQ.Address)
	logrus.Infof("MQ Topic: %s", cfg.MQ.Topic)
	logrus.Infof("Source Base Dir: %s", cfg.Source.BaseDir)
	logrus.Infof("===========================")

	// Initialize database
	db, err := database.NewDatabase(&cfg.Database)
	if err != nil {
		log.Fatalf("Failed to initialize database: %v", err)
	}

	// Initialize SonarQube client
	sqClient := sonarqube.NewClient(cfg.SonarQube.URL, cfg.SonarQube.Token)

	// Initialize repository
	componentRepo := repository.NewComponentRepository(db)

	// Initialize service
	componentService := service.NewComponentService(componentRepo, sqClient)

	// Initialize handler
	componentHandler := handler.NewComponentHandler(componentService)

	// Initialize MQ client for executor
	mqClient, err := client.NewMqClient(cfg.MQ.Address)
	if err != nil {
		log.Fatalf("Failed to initialize MQ client: %v", err)
	}
	defer mqClient.Close()

	// Initialize executor
	exec, err := executor.NewExecutor(cfg, componentRepo, mqClient)
	if err != nil {
		log.Fatalf("Failed to initialize executor: %v", err)
	}

	// Initialize task manager (MQ consumer)
	taskManager, err := consumer.NewTaskManager(cfg, exec)
	if err != nil {
		log.Fatalf("Failed to initialize task manager: %v", err)
	}

	// Start task manager
	errChan := make(chan error, 1)
	if err := taskManager.Start(errChan); err != nil {
		log.Fatalf("Failed to start task manager: %v", err)
	}
	defer taskManager.Stop()

	// Handle errors from task manager
	go func() {
		for err := range errChan {
			logrus.Errorf("Task manager error: %v", err)
		}
	}()

	// Setup router
	r := router.SetupRouter(componentHandler)

	// Handle graceful shutdown
	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, syscall.SIGINT, syscall.SIGTERM)

	// Start HTTP server in a goroutine
	go func() {
		addr := fmt.Sprintf(":%s", cfg.Server.Port)
		logrus.Infof("Starting HTTP server on %s", addr)
		if err := r.Run(addr); err != nil {
			logrus.Fatalf("Failed to start server: %v", err)
		}
	}()

	// Wait for shutdown signal
	sig := <-sigChan
	logrus.Infof("Received signal %v, shutting down...", sig)
}
