package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-plugins/nightingale-webhook-logger/internal/webhook"
)

const (
	defaultPort         = 8080
	defaultMaxBodyBytes = 1 << 20
	defaultMaxEvents    = 100
)

type serverConfig struct {
	Port         int
	Token        string
	MaxBodyBytes int64
	MaxEvents    int
	LogRawEvent  bool
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Stdout); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context, output io.Writer) error {
	config, err := loadConfigFromEnv()
	if err != nil {
		return err
	}

	logger := log.New(output, "", 0)
	server := newHTTPServer(config, logger)
	logger.Printf(`{"timestamp":%q,"level":"info","message":"server started","address":%q,"token_required":%t,"raw_event_logging":%t}`,
		time.Now().UTC().Format(time.RFC3339Nano), server.Addr, config.Token != "", config.LogRawEvent)

	serverErrors := make(chan error, 1)
	go func() {
		serverErrors <- server.ListenAndServe()
	}()

	select {
	case err := <-serverErrors:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return fmt.Errorf("serve HTTP: %w", err)
	case <-ctx.Done():
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("shutdown HTTP server: %w", err)
	}
	return nil
}

func newHTTPServer(config serverConfig, logger *log.Logger) *http.Server {
	return &http.Server{
		Addr: fmt.Sprintf(":%d", config.Port),
		Handler: webhook.NewHandler(webhook.Config{
			Logger:       logger,
			Token:        config.Token,
			MaxBodyBytes: config.MaxBodyBytes,
			MaxEvents:    config.MaxEvents,
			LogRawEvent:  config.LogRawEvent,
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}
}

func loadConfigFromEnv() (serverConfig, error) {
	port, err := envInt("PORT", defaultPort, 1, 65535)
	if err != nil {
		return serverConfig{}, err
	}
	maxBodyBytes, err := envInt64("MAX_BODY_BYTES", defaultMaxBodyBytes, 1)
	if err != nil {
		return serverConfig{}, err
	}
	maxEvents, err := envInt("MAX_EVENTS", defaultMaxEvents, 1, int(^uint(0)>>1))
	if err != nil {
		return serverConfig{}, err
	}
	logRawEvent, err := envBool("LOG_RAW_EVENT", false)
	if err != nil {
		return serverConfig{}, err
	}

	return serverConfig{
		Port:         port,
		Token:        os.Getenv("NIGHTINGALE_WEBHOOK_TOKEN"),
		MaxBodyBytes: maxBodyBytes,
		MaxEvents:    maxEvents,
		LogRawEvent:  logRawEvent,
	}, nil
}

func envInt(name string, fallback, min, max int) (int, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.Atoi(value)
	if err != nil || parsed < min || parsed > max {
		return 0, fmt.Errorf("%s must be an integer between %d and %d", name, min, max)
	}
	return parsed, nil
}

func envInt64(name string, fallback, min int64) (int64, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseInt(value, 10, 64)
	if err != nil || parsed < min {
		return 0, fmt.Errorf("%s must be an integer greater than or equal to %d", name, min)
	}
	return parsed, nil
}

func envBool(name string, fallback bool) (bool, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return false, fmt.Errorf("%s must be a boolean", name)
	}
	return parsed, nil
}
