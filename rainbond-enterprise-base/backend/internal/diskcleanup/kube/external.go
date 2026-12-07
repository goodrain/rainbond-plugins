package kube

import (
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// NewExternalReadOnly is used only behind the mandatory ReadOnlyProvider in
// local-readonly mode. HTTP is limited to a local authenticated API proxy.
func NewExternalReadOnly(region, endpoint, caFile, tokenFile string) (*Provider, error) {
	u, err := url.Parse(endpoint)
	if err != nil || region == "" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, cleanup.ErrInvalid
	}
	local := u.Hostname() == "localhost"
	if ip := net.ParseIP(u.Hostname()); ip != nil {
		local = ip.IsLoopback()
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return nil, cleanup.ErrInvalid
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if caFile != "" {
		data, err := os.ReadFile(caFile)
		if err != nil {
			return nil, cleanup.ErrInvalid
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(data) {
			return nil, cleanup.ErrInvalid
		}
		tlsConfig.RootCAs = pool
	}
	return &Provider{region: region, endpoint: strings.TrimRight(endpoint, "/"), tokenFile: tokenFile, client: &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: tlsConfig}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
