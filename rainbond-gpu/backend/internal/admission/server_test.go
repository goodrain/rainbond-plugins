package admission

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

const testServerName = "rainbond-gpu.rbd-plugins.svc"

func TestTLSServerRequiresValidCertificatePair(t *testing.T) {
	material := newTestCertificate(t, testServerName, time.Now().Add(-time.Hour), time.Now().Add(time.Hour), 1)
	certFile, keyFile := material.writeTo(t, t.TempDir())
	invalidFile := filepath.Join(t.TempDir(), "invalid.pem")
	if err := os.WriteFile(invalidFile, []byte("not a certificate"), 0o600); err != nil {
		t.Fatalf("write invalid certificate: %v", err)
	}

	tests := []struct {
		name       string
		certFile   string
		keyFile    string
		serverName string
	}{
		{name: "missing certificate", certFile: filepath.Join(t.TempDir(), "missing.crt"), keyFile: keyFile, serverName: testServerName},
		{name: "missing private key", certFile: certFile, keyFile: filepath.Join(t.TempDir(), "missing.key"), serverName: testServerName},
		{name: "invalid pair", certFile: invalidFile, keyFile: keyFile, serverName: testServerName},
		{name: "empty server name", certFile: certFile, keyFile: keyFile},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			server, err := NewServer("127.0.0.1:0", test.certFile, test.keyFile, test.serverName, http.NotFoundHandler())
			if err == nil {
				if server != nil {
					_ = server.Close()
				}
				t.Fatal("expected invalid TLS server configuration to be rejected")
			}
		})
	}
}

func TestTLSServerRejectsInvalidCertificateValidityOrSAN(t *testing.T) {
	now := time.Now()
	tests := []struct {
		name       string
		serverName string
		notBefore  time.Time
		notAfter   time.Time
	}{
		{name: "expired", serverName: testServerName, notBefore: now.Add(-2 * time.Hour), notAfter: now.Add(-time.Hour)},
		{name: "not yet valid", serverName: testServerName, notBefore: now.Add(time.Hour), notAfter: now.Add(2 * time.Hour)},
		{name: "wrong DNS SAN", serverName: "other.rbd-plugins.svc", notBefore: now.Add(-time.Hour), notAfter: now.Add(time.Hour)},
	}

	for index, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			material := newTestCertificate(t, testServerName, test.notBefore, test.notAfter, int64(index+1))
			certFile, keyFile := material.writeTo(t, t.TempDir())
			if _, err := NewServer("127.0.0.1:0", certFile, keyFile, test.serverName, http.NotFoundHandler()); err == nil {
				t.Fatal("expected certificate validity or identity error")
			}
		})
	}
}

func TestTLSServerHasSecureHTTPSettingsAndDedicatedRoute(t *testing.T) {
	certFile, keyFile := validTestCertificateFiles(t)
	webhookHandler := http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		response.WriteHeader(http.StatusNoContent)
	})

	server, err := NewServer("127.0.0.1:0", certFile, keyFile, testServerName, webhookHandler)
	if err != nil {
		t.Fatalf("construct TLS server: %v", err)
	}

	if server.httpServer.TLSConfig == nil || server.httpServer.TLSConfig.MinVersion != tls.VersionTLS12 {
		t.Fatalf("expected TLS minimum version 1.2, got %#v", server.httpServer.TLSConfig)
	}
	if server.httpServer.TLSConfig.GetCertificate == nil {
		t.Fatal("expected atomic certificate callback")
	}
	if len(server.httpServer.TLSConfig.Certificates) != 0 {
		t.Fatal("expected certificates to be served through GetCertificate")
	}
	if server.httpServer.ReadTimeout <= 0 || server.httpServer.ReadHeaderTimeout <= 0 ||
		server.httpServer.WriteTimeout <= 0 || server.httpServer.IdleTimeout <= 0 {
		t.Fatal("expected all HTTP server timeouts to be configured")
	}
	if server.httpServer.MaxHeaderBytes <= 0 {
		t.Fatal("expected MaxHeaderBytes to be configured")
	}

	response := serveServerHandler(server, http.MethodPost, WebhookPath)
	if response != http.StatusNoContent {
		t.Fatalf("expected webhook route status %d, got %d", http.StatusNoContent, response)
	}
	if response := serveServerHandler(server, http.MethodGet, "/health"); response != http.StatusNotFound {
		t.Fatalf("expected dedicated TLS server to reject /health, got %d", response)
	}
}

func TestTLSServerBecomesReadyOnlyAfterListening(t *testing.T) {
	material := newTestCertificate(t, testServerName, time.Now().Add(-time.Hour), time.Now().Add(time.Hour), 1)
	certFile, keyFile := material.writeTo(t, t.TempDir())
	server, err := NewServer("127.0.0.1:0", certFile, keyFile, testServerName, http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		response.WriteHeader(http.StatusNoContent)
	}))
	if err != nil {
		t.Fatalf("construct TLS server: %v", err)
	}
	if server.Ready() {
		t.Fatal("server must not be ready before its listener starts")
	}

	errCh := startTestServer(t, server)
	rootPool := x509.NewCertPool()
	rootPool.AddCert(material.certificate)
	response := callTestServer(t, server, rootPool)
	if response.StatusCode != http.StatusNoContent {
		t.Fatalf("expected HTTPS status %d, got %d", http.StatusNoContent, response.StatusCode)
	}
	if response.TLS == nil || response.TLS.Version < tls.VersionTLS12 {
		t.Fatalf("expected TLS 1.2 or newer, got %#v", response.TLS)
	}
	_ = response.Body.Close()

	shutdownTestServer(t, server, errCh)
	if server.Ready() {
		t.Fatal("server must not remain ready after shutdown")
	}
	if err := server.Close(); err != nil {
		t.Fatalf("repeated close should be safe: %v", err)
	}
}

func TestTLSServerReadinessRequiresCurrentCertificateValidity(t *testing.T) {
	now := time.Now()
	material := newTestCertificate(t, testServerName, now.Add(-time.Hour), now.Add(time.Hour), 1)
	certFile, keyFile := material.writeTo(t, t.TempDir())
	server, err := NewServer("127.0.0.1:0", certFile, keyFile, testServerName, http.NotFoundHandler())
	if err != nil {
		t.Fatalf("construct TLS server: %v", err)
	}

	var clock atomic.Int64
	clock.Store(now.UnixNano())
	server.now = func() time.Time { return time.Unix(0, clock.Load()) }
	errCh := startTestServer(t, server)
	if !server.Ready() {
		t.Fatal("expected active listener with valid certificate to be ready")
	}

	clock.Store(now.Add(2 * time.Hour).UnixNano())
	if server.Ready() {
		t.Fatal("expected expired current certificate to make server not ready")
	}
	server.MarkNotReady()
	shutdownTestServer(t, server, errCh)
}

func TestTLSServerPeriodicallyReloadsRotatedCertificate(t *testing.T) {
	now := time.Now()
	first := newTestCertificate(t, testServerName, now.Add(-time.Hour), now.Add(time.Hour), 1)
	second := newTestCertificate(t, testServerName, now.Add(-time.Hour), now.Add(2*time.Hour), 2)
	directory := t.TempDir()
	certFile, keyFile := first.writeTo(t, directory)
	server, err := NewServer("127.0.0.1:0", certFile, keyFile, testServerName, http.NotFoundHandler())
	if err != nil {
		t.Fatalf("construct TLS server: %v", err)
	}
	server.reloadInterval = 10 * time.Millisecond
	errCh := startTestServer(t, server)

	rootPool := x509.NewCertPool()
	rootPool.AddCert(first.certificate)
	rootPool.AddCert(second.certificate)
	if serial := dialServerCertificateSerial(t, server, rootPool); serial.Cmp(first.certificate.SerialNumber) != 0 {
		t.Fatalf("expected initial certificate serial %s, got %s", first.certificate.SerialNumber, serial)
	}

	second.writeTo(t, directory)
	waitForCertificateSerial(t, server, second.certificate.SerialNumber)
	if !server.Ready() {
		t.Fatal("expected server to remain ready after valid certificate rotation")
	}
	if serial := dialServerCertificateSerial(t, server, rootPool); serial.Cmp(second.certificate.SerialNumber) != 0 {
		t.Fatalf("expected rotated certificate serial %s, got %s", second.certificate.SerialNumber, serial)
	}

	shutdownTestServer(t, server, errCh)
}

func TestReloadCertificateRejectsInvalidReplacementWithoutReplacingCurrent(t *testing.T) {
	now := time.Now()
	first := newTestCertificate(t, testServerName, now.Add(-time.Hour), now.Add(time.Hour), 1)
	wrongSAN := newTestCertificate(t, "other.rbd-plugins.svc", now.Add(-time.Hour), now.Add(time.Hour), 2)
	directory := t.TempDir()
	certFile, keyFile := first.writeTo(t, directory)
	server, err := NewServer("127.0.0.1:0", certFile, keyFile, testServerName, http.NotFoundHandler())
	if err != nil {
		t.Fatalf("construct TLS server: %v", err)
	}

	wrongSAN.writeTo(t, directory)
	if err := server.ReloadCertificate(); err == nil {
		t.Fatal("expected wrong-SAN replacement to be rejected")
	}
	current := server.certificate.Load()
	if current == nil || current.Leaf.SerialNumber.Cmp(first.certificate.SerialNumber) != 0 {
		t.Fatal("invalid reload replaced the last valid certificate")
	}
}

func TestTLSServerStaysNotReadyWhenListenFails(t *testing.T) {
	certFile, keyFile := validTestCertificateFiles(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve listener: %v", err)
	}
	defer listener.Close()

	server, err := NewServer(listener.Addr().String(), certFile, keyFile, testServerName, http.NotFoundHandler())
	if err != nil {
		t.Fatalf("construct TLS server: %v", err)
	}
	if err := server.ListenAndServeTLS(); err == nil {
		t.Fatal("expected listener collision to fail")
	}
	if server.Ready() {
		t.Fatal("server must not be ready after listener failure")
	}
}

func startTestServer(t *testing.T, server *Server) <-chan error {
	t.Helper()
	errCh := make(chan error, 1)
	go func() {
		errCh <- server.ListenAndServeTLS()
	}()
	waitForServerReady(t, server)
	return errCh
}

func shutdownTestServer(t *testing.T, server *Server, errCh <-chan error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil {
		t.Fatalf("shutdown TLS server: %v", err)
	}
	if err := <-errCh; err != nil && !errors.Is(err, http.ErrServerClosed) {
		t.Fatalf("serve TLS: %v", err)
	}
}

func callTestServer(t *testing.T, server *Server, roots *x509.CertPool) *http.Response {
	t.Helper()
	client := &http.Client{
		Timeout: 2 * time.Second,
		Transport: &http.Transport{TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
			RootCAs:    roots,
			ServerName: testServerName,
		}},
	}
	request, err := http.NewRequest(http.MethodPost, "https://"+server.Addr().String()+WebhookPath, nil)
	if err != nil {
		t.Fatalf("create HTTPS request: %v", err)
	}
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("call HTTPS server: %v", err)
	}
	return response
}

func dialServerCertificateSerial(t *testing.T, server *Server, roots *x509.CertPool) *big.Int {
	t.Helper()
	connection, err := tls.Dial("tcp", server.Addr().String(), &tls.Config{
		MinVersion: tls.VersionTLS12,
		RootCAs:    roots,
		ServerName: testServerName,
	})
	if err != nil {
		t.Fatalf("dial TLS server: %v", err)
	}
	defer connection.Close()
	certificates := connection.ConnectionState().PeerCertificates
	if len(certificates) == 0 {
		t.Fatal("TLS server returned no peer certificate")
	}
	return certificates[0].SerialNumber
}

func waitForCertificateSerial(t *testing.T, server *Server, serial *big.Int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		certificate := server.certificate.Load()
		if certificate != nil && certificate.Leaf != nil && certificate.Leaf.SerialNumber.Cmp(serial) == 0 {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("TLS server did not load certificate serial %s", serial)
}

func serveServerHandler(server *Server, method, path string) int {
	request, _ := http.NewRequest(method, path, nil)
	response := &statusRecorder{header: make(http.Header)}
	server.httpServer.Handler.ServeHTTP(response, request)
	return response.status
}

type statusRecorder struct {
	header http.Header
	status int
}

func (r *statusRecorder) Header() http.Header { return r.header }
func (r *statusRecorder) Write(body []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return len(body), nil
}
func (r *statusRecorder) WriteHeader(statusCode int) { r.status = statusCode }

func waitForServerReady(t *testing.T, server *Server) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !server.Ready() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if !server.Ready() {
		t.Fatal("TLS server did not become ready")
	}
}

func validTestCertificateFiles(t *testing.T) (string, string) {
	t.Helper()
	material := newTestCertificate(t, testServerName, time.Now().Add(-time.Hour), time.Now().Add(time.Hour), 1)
	return material.writeTo(t, t.TempDir())
}

type testCertificateMaterial struct {
	certificate *x509.Certificate
	certPEM     []byte
	keyPEM      []byte
}

func newTestCertificate(t *testing.T, serverName string, notBefore, notAfter time.Time, serial int64) testCertificateMaterial {
	t.Helper()
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate private key: %v", err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(serial),
		Subject:      pkix.Name{CommonName: serverName},
		DNSNames:     []string{serverName},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment | x509.KeyUsageCertSign,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IsCA:         true,
	}
	certificateDER, err := x509.CreateCertificate(rand.Reader, template, template, &privateKey.PublicKey, privateKey)
	if err != nil {
		t.Fatalf("create certificate: %v", err)
	}
	certificate, err := x509.ParseCertificate(certificateDER)
	if err != nil {
		t.Fatalf("parse generated certificate: %v", err)
	}
	return testCertificateMaterial{
		certificate: certificate,
		certPEM:     pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: certificateDER}),
		keyPEM: pem.EncodeToMemory(&pem.Block{
			Type:  "RSA PRIVATE KEY",
			Bytes: x509.MarshalPKCS1PrivateKey(privateKey),
		}),
	}
}

func (m testCertificateMaterial) writeTo(t *testing.T, directory string) (string, string) {
	t.Helper()
	certFile := filepath.Join(directory, "tls.crt")
	keyFile := filepath.Join(directory, "tls.key")
	if err := os.WriteFile(certFile, m.certPEM, 0o600); err != nil {
		t.Fatalf("write test certificate: %v", err)
	}
	if err := os.WriteFile(keyFile, m.keyPEM, 0o600); err != nil {
		t.Fatalf("write test private key: %v", err)
	}
	return certFile, keyFile
}
