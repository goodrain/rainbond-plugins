package admission

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	serverReadTimeout                = 10 * time.Second
	serverReadHeaderTimeout          = 5 * time.Second
	serverWriteTimeout               = 10 * time.Second
	serverIdleTimeout                = 30 * time.Second
	serverMaxHeaderBytes             = 1 << 20
	defaultCertificateReloadInterval = time.Minute
)

// Server is the dedicated HTTPS endpoint used by the Kubernetes API server.
type Server struct {
	httpServer *http.Server
	certFile   string
	keyFile    string
	serverName string

	certificate    atomic.Pointer[tls.Certificate]
	listenerActive atomic.Bool
	started        atomic.Bool

	listenerMu     sync.RWMutex
	listener       net.Listener
	reloadInterval time.Duration
	now            func() time.Time
}

// NewServer validates the current TLS certificate before constructing a server.
func NewServer(addr, certFile, keyFile, serverName string, handler http.Handler) (*Server, error) {
	if handler == nil {
		return nil, fmt.Errorf("admission handler is required")
	}
	if strings.TrimSpace(serverName) == "" {
		return nil, fmt.Errorf("admission TLS server name is required")
	}

	mux := http.NewServeMux()
	mux.Handle(WebhookPath, handler)
	server := &Server{
		certFile:       certFile,
		keyFile:        keyFile,
		serverName:     serverName,
		reloadInterval: defaultCertificateReloadInterval,
		now:            time.Now,
	}
	server.httpServer = &http.Server{
		Addr:              addr,
		Handler:           mux,
		ReadTimeout:       serverReadTimeout,
		ReadHeaderTimeout: serverReadHeaderTimeout,
		WriteTimeout:      serverWriteTimeout,
		IdleTimeout:       serverIdleTimeout,
		MaxHeaderBytes:    serverMaxHeaderBytes,
		TLSConfig: &tls.Config{
			MinVersion:     tls.VersionTLS12,
			GetCertificate: server.getCertificate,
		},
	}
	if err := server.ReloadCertificate(); err != nil {
		return nil, fmt.Errorf("load admission TLS certificate: %w", err)
	}
	return server, nil
}

// ReloadCertificate atomically replaces the served certificate only after its
// key pair, validity window and configured Service DNS identity all validate.
func (s *Server) ReloadCertificate() error {
	certificate, err := tls.LoadX509KeyPair(s.certFile, s.keyFile)
	if err != nil {
		return fmt.Errorf("load certificate pair: %w", err)
	}
	if len(certificate.Certificate) == 0 {
		return fmt.Errorf("certificate chain is empty")
	}
	leaf, err := x509.ParseCertificate(certificate.Certificate[0])
	if err != nil {
		return fmt.Errorf("parse leaf certificate: %w", err)
	}
	certificate.Leaf = leaf
	if err := validateServerCertificate(&certificate, s.serverName, s.now()); err != nil {
		return err
	}
	s.certificate.Store(&certificate)
	return nil
}

func validateServerCertificate(certificate *tls.Certificate, serverName string, now time.Time) error {
	if certificate == nil || certificate.Leaf == nil {
		return fmt.Errorf("leaf certificate is unavailable")
	}
	if now.Before(certificate.Leaf.NotBefore) {
		return fmt.Errorf("certificate is not valid yet")
	}
	if now.After(certificate.Leaf.NotAfter) {
		return fmt.Errorf("certificate has expired")
	}
	if err := certificate.Leaf.VerifyHostname(serverName); err != nil {
		return fmt.Errorf("certificate does not match configured server name: %w", err)
	}
	return nil
}

func (s *Server) getCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	certificate := s.certificate.Load()
	if err := validateServerCertificate(certificate, s.serverName, s.now()); err != nil {
		return nil, fmt.Errorf("current admission TLS certificate is invalid: %w", err)
	}
	return certificate, nil
}

// ListenAndServeTLS binds the configured address and serves HTTPS requests.
// Readiness becomes true only after the listener exists and the certificate is valid.
func (s *Server) ListenAndServeTLS() error {
	if !s.started.CompareAndSwap(false, true) {
		return fmt.Errorf("admission TLS server has already started")
	}

	listener, err := net.Listen("tcp", s.httpServer.Addr)
	if err != nil {
		return fmt.Errorf("listen for admission HTTPS: %w", err)
	}
	s.listenerMu.Lock()
	s.listener = listener
	s.listenerMu.Unlock()
	s.listenerActive.Store(true)
	defer s.listenerActive.Store(false)

	reloadContext, cancelReload := context.WithCancel(context.Background())
	var reloadWaitGroup sync.WaitGroup
	reloadWaitGroup.Add(1)
	go func() {
		defer reloadWaitGroup.Done()
		s.reloadCertificates(reloadContext)
	}()
	defer func() {
		cancelReload()
		reloadWaitGroup.Wait()
	}()

	return s.httpServer.ServeTLS(listener, "", "")
}

func (s *Server) reloadCertificates(ctx context.Context) {
	ticker := time.NewTicker(s.reloadInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.ReloadCertificate(); err != nil {
				log.Printf("Admission TLS certificate reload failed: %v", err)
			}
		}
	}
}

// Ready reports whether the listener is active and the current certificate is valid.
func (s *Server) Ready() bool {
	if !s.listenerActive.Load() {
		return false
	}
	return validateServerCertificate(s.certificate.Load(), s.serverName, s.now()) == nil
}

// MarkNotReady removes the server from readiness before graceful shutdown starts.
func (s *Server) MarkNotReady() {
	s.listenerActive.Store(false)
}

// Addr returns the bound listener address after the server starts listening.
func (s *Server) Addr() net.Addr {
	s.listenerMu.RLock()
	defer s.listenerMu.RUnlock()
	if s.listener == nil {
		return nil
	}
	return s.listener.Addr()
}

// Shutdown gracefully stops the HTTPS server.
func (s *Server) Shutdown(ctx context.Context) error {
	s.MarkNotReady()
	return s.httpServer.Shutdown(ctx)
}

// Close immediately stops the HTTPS server and is safe to call repeatedly.
func (s *Server) Close() error {
	s.MarkNotReady()
	return s.httpServer.Close()
}
