package runtime

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/coretransport"
)

type installationStatus struct {
	Protocol int    `json:"protocol"`
	Phase    string `json:"phase"`
	Code     string `json:"code,omitempty"`
}

type installationMonitor struct {
	mu       sync.RWMutex
	status   installationStatus
	endpoint string
	client   *http.Client
}

func newInstallationMonitor(endpoint string, scope coretransport.Console, allowHTTP bool) (*installationMonitor, error) {
	origin, err := url.Parse(endpoint)
	if err != nil || (origin.Scheme == "http" && !allowHTTP) {
		return nil, coretransport.ErrConfiguration
	}
	transport, err := coretransport.New(endpoint, coretransport.Files{})
	if err != nil {
		return nil, err
	}
	signed, err := coretransport.NewConsole(endpoint, scope, transport)
	if err != nil {
		return nil, err
	}
	return &installationMonitor{status: installationStatus{Protocol: 1, Phase: "initializing"}, endpoint: strings.TrimSuffix(endpoint, "/") + "/v2/cleanup/installations/reconcile", client: &http.Client{Transport: signed, Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func (m *installationMonitor) snapshot() installationStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.status
}

func (m *installationMonitor) poll(ctx context.Context) {
	status := installationStatus{Protocol: 1, Phase: "initializing", Code: "CLEANUP_INSTALLATION_RETRYING"}
	defer func() { m.mu.Lock(); m.status = status; m.mu.Unlock() }()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, m.endpoint, strings.NewReader("{}"))
	if err != nil {
		return
	}
	response, err := m.client.Do(request)
	if err != nil {
		return
	}
	defer response.Body.Close()
	if response.StatusCode == 404 || response.StatusCode == 405 {
		status.Phase, status.Code = "unsupported", "CLEANUP_PLATFORM_UPGRADE_REQUIRED"
		return
	}
	if response.StatusCode != 200 {
		return
	}
	var envelope struct {
		Bean installationStatus `json:"bean"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, 8192)).Decode(&envelope) != nil || envelope.Bean.Protocol != 1 {
		return
	}
	switch envelope.Bean.Phase {
	case "ready", "initializing", "unsupported", "error":
		status = envelope.Bean
	}
}

func (m *installationMonitor) run(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		m.poll(ctx)
		if m.snapshot().Phase == "ready" {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (m *installationMonitor) guard(next http.Handler, authorize func(*http.Request) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		isStatus := r.URL.Path == "/api/v1/installation"
		if isStatus || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
			if authorize == nil || !authorize(r) {
				http.Error(w, "FORBIDDEN", 403)
				return
			}
			status := m.snapshot()
			if isStatus || status.Phase != "ready" {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Cache-Control", "no-store")
				code := http.StatusOK
				if !isStatus {
					code = http.StatusServiceUnavailable
				}
				w.WriteHeader(code)
				json.NewEncoder(w).Encode(map[string]any{"code": code, "data": status})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
