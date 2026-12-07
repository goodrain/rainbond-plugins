// Package logpolicy manages an explicitly configured Loki runtime retention rule.
// It never deletes log chunks or edits the main Loki configuration.
package logpolicy

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"gopkg.in/yaml.v3"
)

type ConfigMap struct {
	Metadata struct {
		Name            string `json:"name,omitempty"`
		Namespace       string `json:"namespace,omitempty"`
		ResourceVersion string `json:"resourceVersion"`
	} `json:"metadata"`
	Data map[string]string `json:"data"`
}
type Store interface {
	ReadJSON(context.Context, string, any) error
	PatchJSON(context.Context, string, any, any) error
}
type Config struct {
	Namespace, ConfigMap, DataKey, URL string
	AllowHTTP                          bool
	ReadOnly                           bool
	VerifyTimeout, PollInterval        time.Duration
}
type Adapter struct {
	config Config
	store  Store
	client *http.Client
}

func New(c Config, store Store) (*Adapter, error) {
	u, err := url.Parse(c.URL)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(c.AllowHTTP && u.Scheme == "http")) {
		return nil, cleanup.ErrInvalid
	}
	if !c.ReadOnly && (store == nil || c.Namespace == "" || c.ConfigMap == "" || c.DataKey == "" || strings.ContainsAny(c.Namespace+c.ConfigMap, "/\\")) {
		return nil, cleanup.ErrInvalid
	}
	if c.VerifyTimeout <= 0 {
		c.VerifyTimeout = 25 * time.Second
	}
	if c.PollInterval <= 0 {
		c.PollInterval = time.Second
	}
	c.URL = strings.TrimRight(c.URL, "/")
	return &Adapter{config: c, store: store, client: &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func decode(raw []byte) (map[string]any, error) {
	var out map[string]any
	d := yaml.NewDecoder(bytes.NewReader(raw))
	if err := d.Decode(&out); err != nil {
		return nil, cleanup.ErrUnsupported
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return nil, cleanup.ErrUnsupported
	}
	if out == nil {
		return nil, cleanup.ErrUnsupported
	}
	return out, nil
}
func object(v any) map[string]any { out, _ := v.(map[string]any); return out }
func text(v any) string           { out, _ := v.(string); return out }
func days(v any) (int, error) {
	s := text(v)
	if strings.HasSuffix(s, "d") {
		var n int
		if _, err := fmt.Sscanf(s, "%dd", &n); err == nil && s == fmt.Sprintf("%dd", n) && n >= 1 && n <= 365 {
			return n, nil
		}
	}
	d, err := time.ParseDuration(s)
	if err != nil || d%(24*time.Hour) != 0 || d < 24*time.Hour || d > 365*24*time.Hour {
		return 0, cleanup.ErrUnsupported
	}
	return int(d / (24 * time.Hour)), nil
}
func (a *Adapter) fetch(ctx context.Context, path string) (map[string]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.config.URL+path, nil)
	if err != nil {
		return nil, cleanup.ErrUnsupported
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return nil, cleanup.ErrUnsupported
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, cleanup.ErrUnsupported
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil || len(raw) > 1<<20 {
		return nil, cleanup.ErrUnsupported
	}
	return decode(raw)
}
func (a *Adapter) configMapPath() string {
	return "/api/v1/namespaces/" + url.PathEscape(a.config.Namespace) + "/configmaps/" + url.PathEscape(a.config.ConfigMap)
}
func (a *Adapter) CanConfigure() bool { return !a.config.ReadOnly }

func (a *Adapter) Read(ctx context.Context) (int, error) {
	if a.config.ReadOnly {
		config, err := a.fetch(ctx, "/config")
		if err != nil {
			return 0, err
		}
		enabled, _ := object(config["compactor"])["retention_enabled"].(bool)
		if !enabled {
			return 0, cleanup.ErrUnsupported
		}
		// This is the global default only, not proof of every tenant/stream override.
		return days(object(config["limits_config"])["retention_period"])
	}
	var cm ConfigMap
	if err := a.store.ReadJSON(ctx, a.configMapPath(), &cm); err != nil {
		return 0, err
	}
	if _, exists := cm.Data[a.config.DataKey]; !exists {
		return 0, cleanup.ErrUnsupported
	}

	config, err := a.fetch(ctx, "/config")
	if err != nil {
		return 0, err
	}
	auth, ok := config["auth_enabled"].(bool)
	if !ok || auth {
		return 0, cleanup.ErrUnsupported
	}
	enabled, _ := object(config["compactor"])["retention_enabled"].(bool)
	if !enabled || text(object(config["runtime_config"])["file"]) == "" {
		return 0, cleanup.ErrUnsupported
	}
	schema, _ := object(config["schema_config"])["configs"].([]any)
	if len(schema) == 0 {
		return 0, cleanup.ErrUnsupported
	}
	for _, v := range schema {
		entry := object(v)
		store := text(entry["store"])
		period, periodErr := days(object(entry["index"])["period"])
		if (store != "tsdb" && store != "boltdb-shipper") || periodErr != nil || period != 1 {
			return 0, cleanup.ErrUnsupported
		}
	}
	limits := object(config["limits_config"])
	if overrides, ok := limits["retention_stream"].([]any); ok && len(overrides) > 0 {
		return 0, cleanup.ErrUnsupported
	}
	runtime, err := a.fetch(ctx, "/runtime_config")
	if err != nil {
		return 0, err
	}
	tenant := object(object(runtime["overrides"])["fake"])
	if overrides, ok := tenant["retention_stream"].([]any); ok && len(overrides) > 0 {
		return 0, cleanup.ErrUnsupported
	}
	effective := tenant["retention_period"]
	if effective == nil {
		effective = limits["retention_period"]
	}
	return days(effective)
}
func (a *Adapter) Apply(ctx context.Context, retentionDays int) error {
	if a.config.ReadOnly {
		return cleanup.ErrUnsupported
	}
	if retentionDays < 1 || retentionDays > 365 {
		return cleanup.ErrInvalid
	}
	current, err := a.Read(ctx)
	if err != nil {
		return err
	}
	var cm ConfigMap
	if err = a.store.ReadJSON(ctx, a.configMapPath(), &cm); err != nil {
		return err
	}
	raw, ok := cm.Data[a.config.DataKey]
	if !ok || cm.Metadata.ResourceVersion == "" {
		return cleanup.ErrUnsupported
	}
	root, err := decode([]byte(raw))
	if err != nil {
		return err
	}
	overrides := object(root["overrides"])
	if overrides == nil {
		return cleanup.ErrUnsupported
	}
	tenant := object(overrides["fake"])
	if tenant == nil {
		tenant = map[string]any{}
		overrides["fake"] = tenant
	}
	if existing := tenant["retention_period"]; existing != nil {
		configured, err := days(existing)
		if err != nil || configured != current {
			return cleanup.ErrConflict
		}
	}
	if stream, ok := tenant["retention_stream"].([]any); ok && len(stream) > 0 {
		return cleanup.ErrUnsupported
	}
	tenant["retention_period"] = fmt.Sprintf("%dh", retentionDays*24)
	encoded, err := yaml.Marshal(root)
	if err != nil {
		return err
	}
	cm.Data[a.config.DataKey] = string(encoded)
	// Patch only data and resourceVersion; Kubernetes CAS protects concurrent edits.
	payload := map[string]any{"metadata": map[string]string{"resourceVersion": cm.Metadata.ResourceVersion}, "data": cm.Data}
	var applied ConfigMap
	if err = a.store.PatchJSON(ctx, a.configMapPath(), payload, &applied); err != nil {
		return err
	}
	verify, cancel := context.WithTimeout(ctx, a.config.VerifyTimeout)
	defer cancel()
	ticker := time.NewTicker(a.config.PollInterval)
	defer ticker.Stop()
	for {
		effective, readErr := a.Read(verify)
		if readErr == nil && effective == retentionDays {
			return nil
		}
		select {
		case <-verify.Done():
			return cleanup.ErrPolicyPending
		case <-ticker.C:
		}
	}
}
