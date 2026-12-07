// Package coretransport configures authenticated Core TLS without fallback.
package coretransport

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
)

// Files are operator-mounted certificate paths. Values are never returned in errors.
type Files struct{ CAFile, ClientCertFile, ClientKeyFile string }

// Configured reports whether explicit TLS material was requested.
func (f Files) Configured() bool {
	return f.CAFile != "" || f.ClientCertFile != "" || f.ClientKeyFile != ""
}

var ErrConfiguration = errors.New("invalid Core TLS configuration")

// New retains certificate and hostname verification and rejects incomplete or
// plaintext TLS configuration. It never reads platform credentials implicitly.
func New(endpoint string, files Files) (*http.Transport, error) {
	origin, err := url.Parse(endpoint)
	if err != nil || origin.Host == "" || origin.User != nil || (origin.Scheme != "https" && origin.Scheme != "http") || (files.Configured() && origin.Scheme != "https") || (files.ClientCertFile == "") != (files.ClientKeyFile == "") {
		return nil, ErrConfiguration
	}
	base, ok := http.DefaultTransport.(*http.Transport)
	if !ok {
		return nil, ErrConfiguration
	}
	transport := base.Clone()
	config := &tls.Config{MinVersion: tls.VersionTLS12}
	if files.CAFile != "" {
		data, err := readMaterial(files.CAFile)
		if err != nil {
			return nil, ErrConfiguration
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(data) {
			return nil, ErrConfiguration
		}
		config.RootCAs = pool
	}
	if files.ClientCertFile != "" {
		cert, err := readMaterial(files.ClientCertFile)
		if err != nil {
			return nil, ErrConfiguration
		}
		key, err := readMaterial(files.ClientKeyFile)
		if err != nil {
			return nil, ErrConfiguration
		}
		identity, err := tls.X509KeyPair(cert, key)
		if err != nil {
			return nil, ErrConfiguration
		}
		config.Certificates = []tls.Certificate{identity}
	}
	transport.TLSClientConfig = config
	return transport, nil
}

func readMaterial(path string) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, ErrConfiguration
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, (1<<20)+1))
	if err != nil || len(data) == 0 || len(data) > 1<<20 {
		return nil, ErrConfiguration
	}
	return data, nil
}
