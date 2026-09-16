package main

import (
	"flag"
	"fmt"
	"log"

	"github.com/rainbond/rainbond-gpu/internal/config"
	"github.com/rainbond/rainbond-gpu/internal/database"
	"github.com/rainbond/rainbond-gpu/internal/handler"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	"github.com/rainbond/rainbond-gpu/internal/router"
	"github.com/rainbond/rainbond-gpu/internal/watcher"
)

func main() {
	// Parse command line flags
	kubeconfig := flag.String("kubeconfig", "", "Path to kubeconfig file (optional, will use in-cluster config or ~/.kube/config if not specified)")
	flag.Parse()

	// Load configuration from environment variables
	log.Println("Loading configuration from environment variables...")
	cfg := config.Load()
	promStatus := "disabled"
	if cfg.Prometheus.URL != "" {
		promStatus = cfg.Prometheus.URL
	}
	log.Printf("Configuration loaded (Server: %s:%d, Database: %s, Prometheus: %s, KubeConfig: %s)",
		cfg.Server.Host, cfg.Server.Port, cfg.Database.Type, promStatus,
		func() string {
			if *kubeconfig == "" {
				return "in-cluster or default"
			}
			return *kubeconfig
		}())

	// Initialize database
	log.Println("Initializing database...")
	if err := database.Initialize(cfg); err != nil {
		log.Fatalf("Failed to initialize database: %v", err)
	}
	log.Printf("Database initialized successfully (type: %s)", cfg.Database.Type)

	// Initialize Kubernetes client
	log.Println("Initializing Kubernetes client...")
	if err := k8s.Initialize(*kubeconfig); err != nil {
		log.Fatalf("Failed to initialize Kubernetes client: %v", err)
	}
	log.Println("Kubernetes client initialized successfully")

	// Initialize GPU collector
	log.Println("Initializing GPU collector...")
	handler.InitGPUCollector()
	log.Println("GPU collector initialized successfully")

	// Initialize Quota service
	log.Println("Initializing Quota service...")
	handler.InitQuotaService()
	log.Println("Quota service initialized successfully")

	// Initialize Component GPU service
	log.Println("Initializing Component GPU service...")
	handler.InitComponentGPUService()
	log.Println("Component GPU service initialized successfully")

	// Initialize and start Resource Watcher
	log.Println("Initializing Resource Watcher...")
	client := k8s.GetClient()
	if client != nil {
		// Create GPU Configurator
		componentGPUService := handler.GetComponentGPUService()
		gpuConfigurator := watcher.NewGPUConfigurator(client, componentGPUService)

		// Create Resource Watcher with GPU auto-configuration support
		resourceWatcher := watcher.NewResourceWatcher(client, watcher.DefaultEventHandlers(), gpuConfigurator)
		if err := resourceWatcher.Start(); err != nil {
			log.Printf("Warning: Failed to start resource watcher: %v", err)
		}
	} else {
		log.Println("Warning: Kubernetes client not available, skipping resource watcher")
	}

	// Setup router
	log.Println("Setting up HTTP router...")
	r := router.SetupRouter()

	// Start server
	addr := fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port)
	log.Printf("Starting server on %s", addr)
	if err := r.Run(addr); err != nil {
		log.Fatalf("Failed to start server: %v", err)
	}
}
