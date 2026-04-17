package server

import (
	"context"
	"net/http"
	"time"

	"github.com/sirupsen/logrus"
)

// Server serves plugin backend APIs and health checks.
type Server struct {
	httpServer *http.Server
	logger     *logrus.Logger
}

// Config holds the server configuration.
type Config struct {
	Addr       string
	APIHandler http.Handler
	Logger     *logrus.Logger
}

// New creates a new plugin HTTP server.
func New(cfg Config) *Server {
	if cfg.Logger == nil {
		cfg.Logger = logrus.New()
	}

	s := &Server{
		logger: cfg.Logger,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealthz)
	if cfg.APIHandler != nil {
		mux.Handle("/api/", cfg.APIHandler)
	}

	s.httpServer = &http.Server{
		Addr:         cfg.Addr,
		Handler:      mux,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 15 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	return s
}

// Start starts the HTTP server.
func (s *Server) Start() error {
	s.logger.WithField("addr", s.httpServer.Addr).Info("Plugin HTTP server started")
	return s.httpServer.ListenAndServe()
}

// Shutdown gracefully shuts down the server.
func (s *Server) Shutdown(ctx context.Context) error {
	return s.httpServer.Shutdown(ctx)
}

// handleHealthz returns the backend health status.
func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
	w.Write([]byte("ok"))
}
