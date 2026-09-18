package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/rainbond/rainbond-gpu/internal/admission"
	"github.com/rainbond/rainbond-gpu/internal/config"
	"github.com/rainbond/rainbond-gpu/internal/database"
	"github.com/rainbond/rainbond-gpu/internal/handler"
	"github.com/rainbond/rainbond-gpu/internal/k8s"
	"github.com/rainbond/rainbond-gpu/internal/router"
)

const shutdownTimeout = 10 * time.Second

type shutdownComponent interface {
	Shutdown(context.Context) error
}

func main() {
	// Parse command line flags
	kubeconfig := flag.String("kubeconfig", "", "Path to kubeconfig file (optional, will use in-cluster config or ~/.kube/config if not specified)")
	flag.Parse()
	signalContext, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()

	// Load configuration from environment variables
	log.Println("Loading configuration from environment variables...")
	cfg := config.Load()
	if err := cfg.Validate(); err != nil {
		log.Fatalf("Invalid configuration: %v", err)
	}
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
	if err := handler.InitComponentGPUService(); err != nil {
		log.Fatalf("Failed to initialize Component GPU service: %v", err)
	}
	log.Println("Component GPU service initialized successfully")

	componentGPUCache := handler.GetComponentGPUConfigCache()
	webhookHandler := admission.NewHandler(componentGPUCache, admission.WorkloadMutator{})
	webhookAddr := fmt.Sprintf("%s:%d", cfg.Webhook.Host, cfg.Webhook.Port)
	webhookServer, err := admission.NewServer(
		webhookAddr,
		cfg.Webhook.CertFile,
		cfg.Webhook.KeyFile,
		cfg.Webhook.ServerName,
		webhookHandler,
	)
	if err != nil {
		log.Fatalf("Failed to initialize admission HTTPS server: %v", err)
	}

	// Setup router
	log.Println("Setting up HTTP router...")
	r := router.SetupRouter(func() bool {
		if componentGPUCache == nil || !componentGPUCache.Ready() {
			return false
		}
		return webhookServer.Ready()
	})

	// Start both HTTP servers and coordinate failures and process signals from
	// the main goroutine so every exit path performs graceful shutdown.
	addr := fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port)
	log.Printf("Starting server on %s", addr)
	apiServer := &http.Server{
		Addr:              addr,
		Handler:           r,
		ReadTimeout:       10 * time.Second,
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	serverErrors := make(chan error, 2)
	var serverWaitGroup sync.WaitGroup
	serverWaitGroup.Add(1)
	go func() {
		defer serverWaitGroup.Done()
		if err := apiServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErrors <- fmt.Errorf("HTTP API server failed: %w", err)
		}
	}()
	serverWaitGroup.Add(1)
	go func() {
		defer serverWaitGroup.Done()
		log.Printf("Starting admission HTTPS server on %s", webhookAddr)
		if err := webhookServer.ListenAndServeTLS(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErrors <- fmt.Errorf("admission HTTPS server failed: %w", err)
		}
	}()

	var serveErr error
	select {
	case <-signalContext.Done():
		log.Printf("Shutdown requested: %v", signalContext.Err())
	case serveErr = <-serverErrors:
		log.Printf("Service failure triggered shutdown: %v", serveErr)
	}

	webhookServer.MarkNotReady()
	shutdownContext, cancelShutdown := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancelShutdown()
	components := []shutdownComponent{apiServer, webhookServer}
	shutdownErr := shutdownComponents(shutdownContext, components...)
	serverWaitGroup.Wait()
	if serveErr != nil {
		log.Fatalf("Service stopped after runtime failure: %v", serveErr)
	}
	if shutdownErr != nil {
		log.Fatalf("Graceful shutdown failed: %v", shutdownErr)
	}
}

func shutdownComponents(ctx context.Context, components ...shutdownComponent) error {
	errorsChannel := make(chan error, len(components))
	var waitGroup sync.WaitGroup
	for _, component := range components {
		if component == nil {
			continue
		}
		waitGroup.Add(1)
		go func(component shutdownComponent) {
			defer waitGroup.Done()
			errorsChannel <- component.Shutdown(ctx)
		}(component)
	}
	waitGroup.Wait()
	close(errorsChannel)
	var shutdownErrors []error
	for err := range errorsChannel {
		if err != nil {
			shutdownErrors = append(shutdownErrors, err)
		}
	}
	return errors.Join(shutdownErrors...)
}
