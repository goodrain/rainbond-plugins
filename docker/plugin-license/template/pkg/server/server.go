package server

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"time"

	"github.com/goodrain/rainbond-plugin-template/pkg/license"
	"github.com/sirupsen/logrus"
)

// LicenseChecker provides the authorization state shared by static and API routes.
type LicenseChecker interface {
	IsValid() bool
	GetResult() *license.CheckResult
}

// Server serves the licensed frontend and optional fixed backend routes.
type Server struct {
	httpServer *http.Server
	checker    LicenseChecker
	staticFS   fs.FS
	logger     *logrus.Logger
	backend    *httputil.ReverseProxy
}

// Config holds the server configuration.
type Config struct {
	Addr       string
	Checker    LicenseChecker
	StaticFS   fs.FS
	Logger     *logrus.Logger
	BackendURL string
}

// New creates a plugin server. BackendURL must be a fixed HTTP origin, never a request target.
func New(cfg Config) (*Server, error) {
	if cfg.Logger == nil {
		cfg.Logger = logrus.New()
	}
	s := &Server{checker: cfg.Checker, staticFS: cfg.StaticFS, logger: cfg.Logger}
	writeTimeout := 15 * time.Second
	if cfg.BackendURL != "" {
		target, err := url.Parse(cfg.BackendURL)
		if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" || target.User != nil ||
			(target.Path != "" && target.Path != "/") || target.RawQuery != "" || target.ForceQuery || target.Fragment != "" {
			return nil, errors.New("invalid plugin backend origin")
		}
		proxy := httputil.NewSingleHostReverseProxy(target)
		director := proxy.Director
		proxy.Director = func(r *http.Request) {
			director(r)
			r.Host = target.Host
			r.Header.Del("Proxy-Authorization")
		}
		transport := http.DefaultTransport.(*http.Transport).Clone()
		// The packaged upstream is an in-cluster service, not an outbound proxy.
		transport.Proxy = nil
		transport.ResponseHeaderTimeout = 30 * time.Second
		proxy.Transport = transport
		proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
			s.logger.Warn("Plugin backend is unavailable")
			http.Error(w, "plugin backend unavailable", http.StatusBadGateway)
		}
		s.backend = proxy
		// Grafana Live upgrades to a long-lived connection.
		writeTimeout = 0
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/static/main.js", s.handleStaticJS)
	mux.HandleFunc("/healthz", s.handleHealthz)
	if s.backend != nil {
		mux.HandleFunc("/api/", s.handleBackend)
		mux.HandleFunc("/grafana", s.handleBackend)
		mux.HandleFunc("/grafana/", s.handleBackend)
	}
	s.httpServer = &http.Server{Addr: cfg.Addr, Handler: mux, ReadTimeout: 15 * time.Second, WriteTimeout: writeTimeout, IdleTimeout: 60 * time.Second}
	return s, nil
}

func (s *Server) authorized() bool { return s.checker != nil && s.checker.IsValid() }

func (s *Server) handleBackend(w http.ResponseWriter, r *http.Request) {
	if !s.authorized() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	s.backend.ServeHTTP(w, r)
}

// Start starts the HTTP server.
func (s *Server) Start() error {
	s.logger.WithField("addr", s.httpServer.Addr).Info("Plugin HTTP server started")
	return s.httpServer.ListenAndServe()
}

// Shutdown gracefully shuts down the server.
func (s *Server) Shutdown(ctx context.Context) error { return s.httpServer.Shutdown(ctx) }

func (s *Server) handleStaticJS(w http.ResponseWriter, r *http.Request) {
	if !s.authorized() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if s.staticFS == nil {
		http.Error(w, "main.js not found", http.StatusNotFound)
		return
	}
	content, err := fs.ReadFile(s.staticFS, "static/main.js")
	if err != nil {
		http.Error(w, "main.js not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/javascript")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Write(content)
}

func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if s.authorized() {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
		return
	}
	msg := "not licensed"
	if s.checker != nil {
		if result := s.checker.GetResult(); result != nil {
			msg = result.Message
		}
	}
	w.WriteHeader(http.StatusServiceUnavailable)
	w.Write([]byte(msg))
}
