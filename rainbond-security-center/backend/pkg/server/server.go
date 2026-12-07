package server

import (
	"compress/gzip"
	"context"
	"io/fs"
	"net/http"
	"strings"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/pkg/accessgate"
	"github.com/sirupsen/logrus"
)

// Server serves the embedded static files and provides health checks.
type Server struct {
	httpServer *http.Server
	gate       accessgate.Gate
	staticFS   fs.FS
	logger     *logrus.Logger
}

// Config holds the server configuration.
type Config struct {
	Addr             string
	Gate             accessgate.Gate
	StaticFS         fs.FS
	APIHandler       http.Handler
	DatabaseRegistry http.Handler
	Logger           *logrus.Logger
}

// New creates a new plugin HTTP server.
func New(cfg Config) *Server {
	if cfg.Logger == nil {
		cfg.Logger = logrus.New()
	}

	s := &Server{
		gate:     cfg.Gate,
		staticFS: cfg.StaticFS,
		logger:   cfg.Logger,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/static/", s.handleStaticJS)
	mux.HandleFunc("/healthz", s.handleHealthz)
	if cfg.DatabaseRegistry != nil {
		mux.Handle("/v2/", s.gateMiddleware(cfg.DatabaseRegistry))
	}
	if cfg.APIHandler != nil {
		mux.Handle("/api/", s.gateMiddleware(cfg.APIHandler))
	}

	s.httpServer = &http.Server{
		Addr:         cfg.Addr,
		Handler:      s.loggingMiddleware(mux),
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

// handleStaticJS serves the embedded frontend JavaScript file.
// It checks the active gate before serving.
func (s *Server) handleStaticJS(w http.ResponseWriter, r *http.Request) {
	if s.gate == nil || !s.gate.Allowed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}

	assetPath := strings.TrimPrefix(r.URL.Path, "/")
	if !strings.HasPrefix(assetPath, "static/") ||
		strings.Contains(assetPath, "..") ||
		!strings.HasSuffix(assetPath, ".js") ||
		strings.HasSuffix(assetPath, ".js.gz") {
		http.NotFound(w, r)
		return
	}

	content, err := fs.ReadFile(s.staticFS, assetPath)
	if err != nil {
		http.Error(w, "frontend bundle not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/javascript")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Header().Add("Vary", "Accept-Encoding")
	if acceptsGzip(r.Header.Get("Accept-Encoding")) {
		w.Header().Set("Content-Encoding", "gzip")
		if gzipContent, err := fs.ReadFile(s.staticFS, assetPath+".gz"); err == nil {
			_, _ = w.Write(gzipContent)
			return
		}
		gzipWriter := gzip.NewWriter(w)
		defer gzipWriter.Close()
		_, _ = gzipWriter.Write(content)
		return
	}
	_, _ = w.Write(content)
}

func acceptsGzip(value string) bool {
	for _, item := range strings.Split(value, ",") {
		token := strings.ToLower(strings.TrimSpace(item))
		if token == "gzip" || strings.HasPrefix(token, "gzip;") {
			return !strings.Contains(token, "q=0")
		}
	}
	return false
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

func (s *Server) gateMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.gate == nil || !s.gate.Allowed() {
			http.Error(w, "plugin not authorized", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) loggingMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		startedAt := time.Now()
		recorder := &statusRecorder{
			ResponseWriter: w,
			status:         http.StatusOK,
		}

		next.ServeHTTP(recorder, r)

		s.logger.WithFields(logrus.Fields{
			"method":      r.Method,
			"path":        r.URL.RequestURI(),
			"status":      recorder.status,
			"duration_ms": time.Since(startedAt).Milliseconds(),
			"remote_addr": r.RemoteAddr,
		}).Info("Handled HTTP request")
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

// Unwrap lets ResponseController extend the deadline for large bundle downloads.
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }
