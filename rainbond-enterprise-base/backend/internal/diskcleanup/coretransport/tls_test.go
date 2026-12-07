package coretransport

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTransportVerifiesServerAndPresentsClientCertificate(t *testing.T) {
	// Isolated, short-lived test identity; never a platform credential.
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "owned-test"}, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour), IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	public := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	privateDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	private := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: privateDER})
	pair, err := tls.X509KeyPair(public, private)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(public)
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || len(r.TLS.VerifiedChains) == 0 {
			t.Error("client identity not verified")
		}
		w.WriteHeader(204)
	}))
	server.Config.ErrorLog = log.New(io.Discard, "", 0)
	server.TLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}, ClientCAs: pool, ClientAuth: tls.RequireAndVerifyClientCert}
	server.StartTLS()
	defer server.Close()
	dir := t.TempDir()
	certFile := filepath.Join(dir, "test.crt")
	keyFile := filepath.Join(dir, "test.key")
	os.WriteFile(certFile, public, 0600)
	os.WriteFile(keyFile, private, 0600)
	for _, clientIdentity := range []bool{false, true} {
		files := Files{CAFile: certFile}
		if clientIdentity {
			files.ClientCertFile = certFile
			files.ClientKeyFile = keyFile
		}
		transport, err := New(server.URL, files)
		if err != nil {
			t.Fatal(err)
		}
		defer transport.CloseIdleConnections()
		response, err := (&http.Client{Transport: transport}).Get(server.URL)
		if !clientIdentity {
			if err == nil {
				response.Body.Close()
				t.Fatal("missing client certificate accepted")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != 204 {
			t.Fatal(response.StatusCode)
		}
	}
	wrongURL := strings.Replace(server.URL, "127.0.0.1", "wrong.invalid", 1)
	wrong, err := New(wrongURL, Files{CAFile: certFile, ClientCertFile: certFile, ClientKeyFile: keyFile})
	if err != nil {
		t.Fatal(err)
	}
	defer wrong.CloseIdleConnections()
	wrong.Proxy = nil
	wrong.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	response, err := (&http.Client{Transport: wrong}).Get(wrongURL)
	if err == nil {
		response.Body.Close()
		t.Fatal("wrong server identity accepted")
	}
	var mismatch x509.HostnameError
	if !errors.As(err, &mismatch) {
		t.Fatal("hostname verification was not enforced", err)
	}
	transport, err := New(server.URL, Files{})
	if err != nil {
		t.Fatal(err)
	}
	defer transport.CloseIdleConnections()
	if response, err := (&http.Client{Transport: transport}).Get(server.URL); err == nil {
		response.Body.Close()
		t.Fatal("untrusted server accepted")
	}
}

func TestTLSFilesCannotSilentlyFallBackToPlaintext(t *testing.T) {
	for _, files := range []Files{{CAFile: "missing"}, {ClientCertFile: "missing"}, {ClientKeyFile: "missing"}} {
		if _, err := New("http://core.internal", files); err == nil {
			t.Fatal("TLS ignored on HTTP")
		}
		if _, err := New("https://core.internal", files); err == nil {
			t.Fatal("invalid TLS files accepted")
		}
	}
}
