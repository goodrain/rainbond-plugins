package server

import (
	"context"
	"net/http"
	"time"

	"github.com/goodrain/rainbond-vm/backend/pkg/accessgate"
	"github.com/sirupsen/logrus"
)

// Server serves the embedded static files and provides health checks.
type Server struct {
	httpServer *http.Server
	gate       accessgate.Gate
	logger     *logrus.Logger
}

// Config holds the server configuration.
type Config struct {
	Addr       string
	Gate       accessgate.Gate
	APIHandler http.Handler
	Logger     *logrus.Logger
}

// New creates a new plugin HTTP server.
func New(cfg Config) *Server {
	if cfg.Logger == nil {
		cfg.Logger = logrus.New()
	}

	s := &Server{
		gate:   cfg.Gate,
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

// handleHealthz returns the health status.
// Returns 200 if the gate allows access, 503 otherwise.
func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if s.gate != nil && s.gate.Allowed() {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
	} else {
		msg := "not licensed"
		if s.gate != nil && s.gate.Message() != "" {
			msg = s.gate.Message()
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(msg))
	}
}
