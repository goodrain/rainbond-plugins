package server

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugin-template/pkg/license"
	"github.com/goodrain/rainbond-plugin-template/pkg/model"
	"github.com/goodrain/rainbond-plugin-template/pkg/service"
	"github.com/sirupsen/logrus"
)

const (
	topQuerySlowThreshold       = time.Second
	currentEndTimeMetaTolerance = 15 * time.Second
	defaultTopLimit             = 5
	defaultSummaryLimit         = 50
	httpLoggerSyncTTL           = 30 * time.Second
)

// Server serves the embedded static files and provides health checks.
type Server struct {
	httpServer       *http.Server
	checker          *license.Checker
	staticFS         embed.FS
	logger           *logrus.Logger
	collector        *service.InternalRouteCollector
	queryStore       RouteGroupQueryStore
	slaService       SLAService
	overviewService  OverviewService
	configStore      ConfigStore
	defaultSLATarget float64
	httpLoggerSyncer HTTPLoggerSyncer
	httpLoggerMode   string
	grafanaBaseURL   *url.URL
	syncMu           sync.Mutex
	appSyncs         map[string]time.Time
}

// Config holds the server configuration.
type Config struct {
	Addr             string
	Checker          *license.Checker
	StaticFS         embed.FS
	Logger           *logrus.Logger
	Collector        *service.InternalRouteCollector
	QueryStore       RouteGroupQueryStore
	SLAService       SLAService
	OverviewService  OverviewService
	ConfigStore      ConfigStore
	DefaultSLATarget float64
	HTTPLoggerSyncer HTTPLoggerSyncer
	HTTPLoggerMode   string
	GrafanaBaseURL   string
}

type RouteGroupQueryStore interface {
	ListRouteGroups(ctx context.Context, scope model.AggregateScope, window model.Window, limit int, sortBy string) ([]model.RouteGroupItem, error)
}

type RouteGroupAtQueryStore interface {
	ListRouteGroupsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time, limit int, sortBy string) ([]model.RouteGroupItem, error)
}

type AppTrafficQueryStore interface {
	ListApps(ctx context.Context, scope model.AggregateScope, window model.Window, limit int, sortBy string) ([]model.AppTrafficItem, error)
}

type AppTrafficAtQueryStore interface {
	ListAppsAt(ctx context.Context, scope model.AggregateScope, window model.Window, endTime time.Time, limit int, sortBy string) ([]model.AppTrafficItem, error)
}

type AppComponentSummaryStore interface {
	ListAppComponentSummaries(ctx context.Context, appID string, window model.Window, limit int) ([]model.AppComponentSummary, error)
}

type AppComponentSummaryAtStore interface {
	ListAppComponentSummariesAt(ctx context.Context, appID string, window model.Window, endTime time.Time, limit int) ([]model.AppComponentSummary, error)
}

type RouteGroupSnapshotMetaStore interface {
	GetRouteGroupSnapshotMeta(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string) (model.QueryMeta, error)
}

type AppTrafficSnapshotMetaStore interface {
	GetAppTrafficSnapshotMeta(ctx context.Context, scope model.AggregateScope, window model.Window, sortBy string) (model.QueryMeta, error)
}

type SLAService interface {
	GetAppSLA(ctx context.Context, appID string, window model.Window) (model.SLAStatus, error)
}

type SLAAtService interface {
	GetAppSLAAt(ctx context.Context, appID string, window model.Window, endTime time.Time) (model.SLAStatus, error)
}

type OverviewService interface {
	GetPlatformOverview(ctx context.Context, window model.Window) (model.Overview, error)
	GetAppOverview(ctx context.Context, appID string, window model.Window) (model.Overview, error)
	GetComponentOverview(ctx context.Context, componentID string, window model.Window) (model.Overview, error)
	GetPlatformRealtimeTrend(ctx context.Context, window model.Window) (model.OverviewTrend, error)
	GetAppRealtimeTrend(ctx context.Context, appID string, window model.Window) (model.OverviewTrend, error)
	GetComponentRealtimeTrend(ctx context.Context, componentID string, window model.Window) (model.OverviewTrend, error)
	GetPlatformNodeSummaries(ctx context.Context, window model.Window) ([]model.PlatformNodeSummary, error)
	GetPlatformNodeDetail(ctx context.Context, nodeName string, window model.Window) (model.PlatformNodeDetail, error)
}

type OverviewAtService interface {
	GetPlatformOverviewAt(ctx context.Context, window model.Window, endTime time.Time) (model.Overview, error)
	GetAppOverviewAt(ctx context.Context, appID string, window model.Window, endTime time.Time) (model.Overview, error)
	GetComponentOverviewAt(ctx context.Context, componentID string, window model.Window, endTime time.Time) (model.Overview, error)
	GetPlatformRealtimeTrendAt(ctx context.Context, window model.Window, endTime time.Time) (model.OverviewTrend, error)
	GetAppRealtimeTrendAt(ctx context.Context, appID string, window model.Window, endTime time.Time) (model.OverviewTrend, error)
	GetComponentRealtimeTrendAt(ctx context.Context, componentID string, window model.Window, endTime time.Time) (model.OverviewTrend, error)
}

type ConfigStore interface {
	GetSLAConfig(ctx context.Context, appID string, defaultTarget float64) (model.SLAConfig, error)
	SaveSLAConfig(ctx context.Context, cfg model.SLAConfig) error
	DeleteSLAConfig(ctx context.Context, appID string) error
	GetRouteGroupRules(ctx context.Context, appID string) ([]model.RouteGroupRule, error)
	SaveRouteGroupRules(ctx context.Context, appID string, rules []model.RouteGroupRule) error
}

type HTTPLoggerSyncer interface {
	SyncHTTPLogger(ctx context.Context, namespace, appID string) error
}

type HTTPLoggerAppSyncer interface {
	SyncHTTPLoggerForApp(ctx context.Context, namespace, matchAppID, mappingAppID string) error
}

type HTTPLoggerAppRouteSyncer interface {
	SyncHTTPLoggerForAppRoutes(ctx context.Context, namespace, matchAppID, mappingAppID string, serviceAliases []string) error
}

type HTTPLoggerAppRouteMetadataSyncer interface {
	SyncHTTPLoggerForAppRoutesWithMetadata(ctx context.Context, namespace, matchAppID, mappingAppID string, serviceAliases []string, metadata model.RouteMappingMetadata) error
}

const maxCollectorBatchSize = 5000
const maxCollectorBodyBytes = 8 << 20

// New creates a new plugin HTTP server.
func New(cfg Config) *Server {
	if cfg.Logger == nil {
		cfg.Logger = logrus.New()
	}
	if cfg.DefaultSLATarget <= 0 {
		cfg.DefaultSLATarget = 0.99
	}
	cfg.HTTPLoggerMode = normalizeHTTPLoggerMode(cfg.HTTPLoggerMode)

	s := &Server{
		checker:          cfg.Checker,
		staticFS:         cfg.StaticFS,
		logger:           cfg.Logger,
		collector:        cfg.Collector,
		queryStore:       cfg.QueryStore,
		slaService:       cfg.SLAService,
		overviewService:  cfg.OverviewService,
		configStore:      cfg.ConfigStore,
		defaultSLATarget: cfg.DefaultSLATarget,
		httpLoggerSyncer: cfg.HTTPLoggerSyncer,
		httpLoggerMode:   cfg.HTTPLoggerMode,
		appSyncs:         make(map[string]time.Time),
	}
	if strings.TrimSpace(cfg.GrafanaBaseURL) != "" {
		parsed, err := url.Parse(strings.TrimSpace(cfg.GrafanaBaseURL))
		if err != nil || parsed.Scheme == "" || parsed.Host == "" {
			s.logger.WithError(err).WithField("grafana_base_url", cfg.GrafanaBaseURL).Warn("invalid grafana base url, grafana proxy is disabled")
		} else {
			s.grafanaBaseURL = parsed
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/static/main.js", s.handleStaticJS)
	mux.HandleFunc("/healthz", s.handleHealthz)
	mux.HandleFunc("/grafana", s.handleGrafanaProxy)
	mux.HandleFunc("/grafana/", s.handleGrafanaProxy)
	mux.HandleFunc("/api/v1/collector/apisix/logs", s.handleCollectApisixLogs)
	mux.HandleFunc("/api/v1/platform/apps/top-errors", s.handlePlatformAppTopErrors)
	mux.HandleFunc("/api/v1/platform/apps/top-latency", s.handlePlatformAppTopLatency)
	mux.HandleFunc("/api/v1/platform/apps/top-throughput", s.handlePlatformAppTopThroughput)
	mux.HandleFunc("/api/v1/platform/apps/rankings", s.handlePlatformAppRankings)
	mux.HandleFunc("/api/v1/platform/internal-routes/top-errors", s.handlePlatformTopErrors)
	mux.HandleFunc("/api/v1/platform/internal-routes/top-latency", s.handlePlatformTopLatency)
	mux.HandleFunc("/api/v1/platform/nodes/", s.handlePlatformNodeRoutes)
	mux.HandleFunc("/api/v1/platform/nodes/summary", s.handlePlatformNodeSummary)
	mux.HandleFunc("/api/v1/platform/overview/trend", s.handlePlatformOverviewTrend)
	mux.HandleFunc("/api/v1/platform/overview", s.handlePlatformOverview)
	mux.HandleFunc("/api/v1/teams/", s.handleTeamRoutes)
	mux.HandleFunc("/api/v1/apps/", s.handleAppRoutes)
	mux.HandleFunc("/api/v1/components/", s.handleComponentRoutes)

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

// handleStaticJS serves the embedded main.js file.
// It checks the license before serving.
func (s *Server) handleStaticJS(w http.ResponseWriter, r *http.Request) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}

	content, err := s.staticFS.ReadFile("static/main.js")
	if err != nil {
		http.Error(w, "main.js not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/javascript")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.Write(content)
}

// handleHealthz returns the health status.
// Returns 200 if licensed, 503 if not.
func (s *Server) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if s.isLicensed() {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
	} else {
		msg := "not licensed"
		if result := s.checker.GetResult(); result != nil {
			msg = result.Message
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(msg))
	}
}

func (s *Server) handleGrafanaProxy(w http.ResponseWriter, r *http.Request) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if s.grafanaBaseURL == nil {
		http.Error(w, "grafana proxy is not configured", http.StatusServiceUnavailable)
		return
	}

	proxy := httputil.NewSingleHostReverseProxy(s.grafanaBaseURL)
	originalDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		originalDirector(req)
		req.URL.Path = grafanaUpstreamPath(r.URL.Path)
		req.URL.RawPath = ""
		req.URL.RawQuery = r.URL.RawQuery
		req.Host = s.grafanaBaseURL.Host
		req.Header.Del("Authorization")
		req.Header.Del("Proxy-Authorization")
		if req.Header.Get("X-Forwarded-Prefix") == "" {
			req.Header.Set("X-Forwarded-Prefix", "/grafana")
		}
	}
	proxy.ModifyResponse = func(resp *http.Response) error {
		rewriteGrafanaResponseHeaders(resp.Header)
		return nil
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
		s.logger.WithError(err).WithField("path", r.URL.Path).Warn("grafana proxy failed")
		http.Error(w, "grafana proxy failed", http.StatusBadGateway)
	}
	proxy.ServeHTTP(w, r)
}

func grafanaUpstreamPath(path string) string {
	path = strings.TrimPrefix(path, "/grafana")
	if path == "" || path == "/" {
		return "/"
	}
	if !strings.HasPrefix(path, "/") {
		return "/" + path
	}
	return path
}

func rewriteGrafanaResponseHeaders(header http.Header) {
	header.Set("X-Frame-Options", "SAMEORIGIN")
	if location := header.Get("Location"); location != "" {
		header.Set("Location", rewriteGrafanaLocation(location))
	}
	cookies := header.Values("Set-Cookie")
	if len(cookies) == 0 {
		return
	}
	header.Del("Set-Cookie")
	for _, cookie := range cookies {
		header.Add("Set-Cookie", rewriteGrafanaCookiePath(cookie))
	}
}

func rewriteGrafanaLocation(location string) string {
	if location == "" || strings.HasPrefix(location, "/grafana/") || location == "/grafana" {
		return location
	}
	parsed, err := url.Parse(location)
	if err != nil {
		return location
	}
	if parsed.Scheme == "" && parsed.Host == "" {
		parsed.Path = "/grafana" + ensureLeadingSlash(parsed.Path)
		return parsed.String()
	}
	parsed.Scheme = ""
	parsed.Host = ""
	parsed.User = nil
	parsed.Path = "/grafana" + ensureLeadingSlash(parsed.Path)
	return parsed.String()
}

func rewriteGrafanaCookiePath(cookie string) string {
	parts := strings.Split(cookie, ";")
	replaced := false
	for i, part := range parts {
		trimmed := strings.TrimSpace(part)
		if strings.HasPrefix(strings.ToLower(trimmed), "path=") {
			parts[i] = preserveCookieSpacing(part, "Path=/grafana")
			replaced = true
		}
	}
	if !replaced {
		parts = append(parts, " Path=/grafana")
	}
	return strings.Join(parts, ";")
}

func preserveCookieSpacing(original, replacement string) string {
	prefixLen := len(original) - len(strings.TrimLeft(original, " "))
	if prefixLen <= 0 {
		return replacement
	}
	return original[:prefixLen] + replacement
}

func ensureLeadingSlash(path string) string {
	if path == "" {
		return "/"
	}
	if strings.HasPrefix(path, "/") {
		return path
	}
	return "/" + path
}

func (s *Server) handleCollectApisixLogs(w http.ResponseWriter, r *http.Request) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.collector == nil {
		http.Error(w, "collector is not configured", http.StatusServiceUnavailable)
		return
	}

	s.logger.WithFields(logrus.Fields{
		"remote_addr":    r.RemoteAddr,
		"content_type":   r.Header.Get("Content-Type"),
		"content_length": r.ContentLength,
		"user_agent":     r.UserAgent(),
	}).Debug("receiving apisix access logs")
	logs, err := decodeAccessLogs(http.MaxBytesReader(w, r.Body, maxCollectorBodyBytes))
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"remote_addr":    r.RemoteAddr,
			"content_type":   r.Header.Get("Content-Type"),
			"content_length": r.ContentLength,
		}).Warn("decode apisix access logs failed")
		if isRequestBodyTooLarge(err.Error()) {
			http.Error(w, "collector payload is too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if len(logs) > maxCollectorBatchSize {
		http.Error(w, "collector batch is too large", http.StatusRequestEntityTooLarge)
		return
	}
	s.logger.WithFields(logrus.Fields{
		"log_count": len(logs),
	}).Debug("received apisix access logs")
	collectCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := s.collector.Collect(collectCtx, logs); err != nil {
		s.logger.WithError(err).WithField("log_count", len(logs)).Warn("collect apisix logs failed")
		http.Error(w, "collect logs failed", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]interface{}{
		"data": map[string]interface{}{"accepted": len(logs)},
	})
}

func (s *Server) handlePlatformTopErrors(w http.ResponseWriter, r *http.Request) {
	s.handleTopRoutes(w, r, model.AggregateScope{Kind: model.ScopePlatform}, "errors")
}

func (s *Server) handlePlatformTopLatency(w http.ResponseWriter, r *http.Request) {
	s.handleTopRoutes(w, r, model.AggregateScope{Kind: model.ScopePlatform}, "latency")
}

func (s *Server) handlePlatformAppTopErrors(w http.ResponseWriter, r *http.Request) {
	s.handleTopApps(w, r, model.AggregateScope{Kind: model.ScopePlatform}, "errors")
}

func (s *Server) handlePlatformAppTopLatency(w http.ResponseWriter, r *http.Request) {
	s.handleTopApps(w, r, model.AggregateScope{Kind: model.ScopePlatform}, "latency")
}

func (s *Server) handlePlatformAppTopThroughput(w http.ResponseWriter, r *http.Request) {
	s.handleTopApps(w, r, model.AggregateScope{Kind: model.ScopePlatform}, "throughput")
}

func (s *Server) handlePlatformAppRankings(w http.ResponseWriter, r *http.Request) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	store, ok := s.queryStore.(AppTrafficQueryStore)
	if !ok || store == nil {
		http.Error(w, "app traffic store is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	limit := parseLimit(r.URL.Query().Get("limit"), 200)
	scope := model.AggregateScope{Kind: model.ScopePlatform}
	rankings := make(map[string][]model.AppTrafficItem, 3)
	meta := model.QueryMeta{Window: window}
	for _, sortBy := range []string{"errors", "latency", "throughput"} {
		var items []model.AppTrafficItem
		if hasEndTime {
			if atStore, ok := store.(AppTrafficAtQueryStore); ok {
				items, err = atStore.ListAppsAt(r.Context(), scope, window, endTime, limit, sortBy)
			} else {
				items, err = store.ListApps(r.Context(), scope, window, limit, sortBy)
			}
		} else {
			items, err = store.ListApps(r.Context(), scope, window, limit, sortBy)
		}
		if err != nil {
			s.logger.WithError(err).WithFields(logrus.Fields{"window": window, "sort_by": sortBy}).Warn("list consolidated app rankings failed")
			writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
				"data":     map[string][]model.AppTrafficItem{},
				"warnings": []string{"redis app traffic buckets are unavailable"},
				"meta":     model.QueryMeta{Window: window, Partial: true, Stale: true},
			})
			return
		}
		if items == nil {
			items = []model.AppTrafficItem{}
		}
		rankings[sortBy] = items
		if !hasEndTime || isNearCurrentEndTime(endTime) {
			if metaStore, ok := s.queryStore.(AppTrafficSnapshotMetaStore); ok {
				if itemMeta, err := metaStore.GetAppTrafficSnapshotMeta(r.Context(), scope, window, sortBy); err == nil {
					meta.Partial = meta.Partial || itemMeta.Partial
					meta.Stale = meta.Stale || itemMeta.Stale
					if itemMeta.FreshnessSeconds > meta.FreshnessSeconds {
						meta.FreshnessSeconds = itemMeta.FreshnessSeconds
					}
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     rankings,
		"meta":     meta,
		"warnings": []string{},
	})
}

func (s *Server) handlePlatformOverview(w http.ResponseWriter, r *http.Request) {
	s.handleOverview(w, r, model.AggregateScope{Kind: model.ScopePlatform})
}

func (s *Server) handlePlatformOverviewTrend(w http.ResponseWriter, r *http.Request) {
	s.handleOverviewTrend(w, r, model.AggregateScope{Kind: model.ScopePlatform})
}

func (s *Server) handlePlatformNodeSummary(w http.ResponseWriter, r *http.Request) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.overviewService == nil {
		http.Error(w, "overview service is not configured", http.StatusServiceUnavailable)
		return
	}
	window, _, _, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.logger.WithFields(logrus.Fields{
		"window": window,
	}).Debug("querying platform node summaries")
	nodes, err := s.overviewService.GetPlatformNodeSummaries(r.Context(), window)
	if err != nil {
		s.logger.WithError(err).WithField("window", window).Warn("get platform node summaries failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     []model.PlatformNodeSummary{},
			"warnings": []string{"prometheus node summary query is unavailable"},
			"meta":     model.QueryMeta{Window: window, Partial: true, Stale: true},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     nodes,
		"warnings": []string{},
		"meta":     model.QueryMeta{Window: window},
	})
}

func (s *Server) handlePlatformNodeRoutes(w http.ResponseWriter, r *http.Request) {
	id, suffix, ok := splitScopedPath(r.URL.Path, "/api/v1/platform/nodes/")
	if !ok || suffix != "/detail" {
		http.NotFound(w, r)
		return
	}
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.overviewService == nil {
		http.Error(w, "overview service is not configured", http.StatusServiceUnavailable)
		return
	}
	window, _, _, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.logger.WithFields(logrus.Fields{
		"node":   id,
		"window": window,
	}).Debug("querying platform node detail")
	detail, err := s.overviewService.GetPlatformNodeDetail(r.Context(), id, window)
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"node":   id,
			"window": window,
		}).Warn("get platform node detail failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     nil,
			"warnings": []string{"prometheus node detail query is unavailable"},
			"meta":     model.QueryMeta{Window: window, Partial: true, Stale: true},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     detail,
		"warnings": []string{},
		"meta":     model.QueryMeta{Window: window},
	})
}

func (s *Server) handleTeamRoutes(w http.ResponseWriter, r *http.Request) {
	id, suffix, ok := splitScopedPath(r.URL.Path, "/api/v1/teams/")
	if !ok {
		http.NotFound(w, r)
		return
	}
	if strings.HasPrefix(suffix, "/apps/") {
		var sortBy string
		switch {
		case strings.HasSuffix(suffix, "/top-errors"):
			sortBy = "errors"
		case strings.HasSuffix(suffix, "/top-latency"):
			sortBy = "latency"
		case strings.HasSuffix(suffix, "/top-throughput"):
			sortBy = "throughput"
		default:
			http.NotFound(w, r)
			return
		}
		s.handleTopApps(w, r, model.AggregateScope{Kind: model.ScopeTeam, ID: id}, sortBy)
		return
	}
	if !strings.HasPrefix(suffix, "/internal-routes/") {
		http.NotFound(w, r)
		return
	}
	sortBy := "requests"
	if strings.HasSuffix(suffix, "/top-errors") {
		sortBy = "errors"
	}
	if strings.HasSuffix(suffix, "/top-latency") {
		sortBy = "latency"
	}
	s.handleTopRoutes(w, r, model.AggregateScope{Kind: model.ScopeTeam, ID: id}, sortBy)
}

func (s *Server) handleAppRoutes(w http.ResponseWriter, r *http.Request) {
	id, suffix, ok := splitScopedPath(r.URL.Path, "/api/v1/apps/")
	if !ok {
		http.NotFound(w, r)
		return
	}
	if suffix == "/sla/config" {
		s.handleAppSLAConfig(w, r, id)
		return
	}
	if suffix == "/sla" {
		s.handleAppSLA(w, r, id)
		return
	}
	if suffix == "/overview" {
		s.handleOverview(w, r, model.AggregateScope{Kind: model.ScopeApp, ID: id})
		return
	}
	if suffix == "/overview/trend" {
		s.handleOverviewTrend(w, r, model.AggregateScope{Kind: model.ScopeApp, ID: id})
		return
	}
	if suffix == "/gateway/http-logger/sync" {
		s.handleAppHTTPLoggerSync(w, r, id)
		return
	}
	if suffix == "/components/summary" {
		s.handleAppComponentSummary(w, r, id)
		return
	}
	if !strings.HasPrefix(suffix, "/internal-routes/") {
		http.NotFound(w, r)
		return
	}
	if suffix == "/internal-routes/rules" {
		s.handleAppRouteGroupRules(w, r, id)
		return
	}
	sortBy := "requests"
	if strings.HasSuffix(suffix, "/top-errors") {
		sortBy = "errors"
	}
	if strings.HasSuffix(suffix, "/top-latency") {
		sortBy = "latency"
	}
	if strings.HasSuffix(suffix, "/summary") {
		sortBy = "summary"
	}
	s.handleTopRoutes(w, r, model.AggregateScope{Kind: model.ScopeApp, ID: id}, sortBy)
}

func (s *Server) handleAppSLA(w http.ResponseWriter, r *http.Request, appID string) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.slaService == nil {
		http.Error(w, "sla service is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.logger.WithFields(logrus.Fields{
		"app_id": appID,
		"window": window,
	}).Debug("querying app sla")
	var status model.SLAStatus
	if hasEndTime {
		if atService, ok := s.slaService.(SLAAtService); ok {
			status, err = atService.GetAppSLAAt(r.Context(), appID, window, endTime)
		} else {
			status, err = s.slaService.GetAppSLA(r.Context(), appID, window)
		}
	} else {
		status, err = s.slaService.GetAppSLA(r.Context(), appID, window)
	}
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"app_id": appID,
			"window": window,
		}).Warn("get app sla failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     nil,
			"warnings": []string{"prometheus sla query is unavailable"},
			"meta": model.QueryMeta{
				Window:  window,
				Partial: true,
				Stale:   true,
			},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     status,
		"warnings": []string{},
		"meta":     model.QueryMeta{Window: window},
	})
}

func (s *Server) handleAppSLAConfig(w http.ResponseWriter, r *http.Request, appID string) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if s.configStore == nil {
		http.Error(w, "config store is not configured", http.StatusServiceUnavailable)
		return
	}
	switch r.Method {
	case http.MethodGet:
		s.logger.WithField("app_id", appID).Debug("querying app sla config")
		cfg, err := s.configStore.GetSLAConfig(r.Context(), appID, s.defaultSLATarget)
		if err != nil {
			s.logger.WithError(err).WithField("app_id", appID).Warn("get sla config failed")
			http.Error(w, "get sla config failed", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"data": cfg})
	case http.MethodPut:
		var payload model.SLAConfig
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "invalid sla config payload"})
			return
		}
		payload.AppID = appID
		payload.Domain = strings.TrimSpace(payload.Domain)
		payload.Scheme = strings.ToLower(strings.TrimSpace(payload.Scheme))
		payload.URL = strings.TrimSpace(payload.URL)
		if payload.Domain != "" {
			healthURL, err := gatewayDomainHealthURL(payload.Domain, payload.Scheme)
			if err != nil {
				writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
				return
			}
			payload.URL = healthURL
			payload.Source = "gateway_domain"
		}
		if err := service.ValidateSLAHealthURL(payload.URL); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
			return
		}
		if payload.Target <= 0 {
			payload.Target = 0.99
		}
		if payload.Target > 1 {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "target must be in (0,1]"})
			return
		}
		payload.Enabled = true
		payload.IntervalSeconds = 10
		payload.TimeoutSeconds = 3
		payload.SuccessStatusMin = 200
		payload.SuccessStatusMax = 399
		payload.UpdatedAt = time.Now().Unix()
		s.logger.WithFields(logrus.Fields{
			"app_id": appID,
			"domain": payload.Domain,
			"url":    payload.URL,
			"target": payload.Target,
		}).Info("saving app sla config")
		if err := s.configStore.SaveSLAConfig(r.Context(), payload); err != nil {
			s.logger.WithError(err).WithFields(logrus.Fields{
				"app_id": appID,
				"target": payload.Target,
			}).Warn("save sla config failed")
			http.Error(w, "save sla config failed", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"data": payload})
	case http.MethodDelete:
		s.logger.WithField("app_id", appID).Info("deleting app sla config")
		if err := s.configStore.DeleteSLAConfig(r.Context(), appID); err != nil {
			s.logger.WithError(err).WithField("app_id", appID).Warn("delete sla config failed")
			http.Error(w, "delete sla config failed", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"data": model.SLAConfig{AppID: appID, Target: s.defaultSLATarget},
		})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func gatewayDomainHealthURL(domain, scheme string) (string, error) {
	domain = strings.TrimSpace(domain)
	scheme = strings.ToLower(strings.TrimSpace(scheme))
	if domain == "" {
		return "", fmt.Errorf("domain is required")
	}
	if scheme == "" {
		scheme = "http"
	}
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("scheme must be http or https")
	}
	if strings.Contains(domain, "*") || strings.Contains(domain, "://") || strings.ContainsAny(domain, "/?#") || strings.Contains(domain, " ") {
		return "", fmt.Errorf("domain must be a valid host")
	}
	parsed := &url.URL{Scheme: scheme, Host: domain, Path: "/"}
	if parsed.Hostname() == "" {
		return "", fmt.Errorf("domain must be a valid host")
	}
	return parsed.String(), nil
}

func (s *Server) handleAppHTTPLoggerSync(w http.ResponseWriter, r *http.Request, appID string) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.httpLoggerMode == "off" {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"data": map[string]interface{}{
				"mode":    s.httpLoggerMode,
				"synced":  false,
				"message": "http-logger is disabled",
			},
		})
		return
	}
	if s.httpLoggerSyncer == nil {
		http.Error(w, "http logger syncer is not configured", http.StatusServiceUnavailable)
		return
	}
	var payload struct {
		Namespace        string   `json:"namespace"`
		RegionAppID      string   `json:"region_app_id"`
		RegionName       string   `json:"region_name"`
		TeamName         string   `json:"team_name"`
		TeamAlias        string   `json:"team_alias"`
		AppName          string   `json:"app_name"`
		ServiceAliases   []string `json:"service_aliases"`
		ComponentAliases []string `json:"component_aliases"`
	}
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "invalid http logger sync payload"})
		return
	}
	payload.Namespace = strings.TrimSpace(payload.Namespace)
	payload.RegionAppID = strings.TrimSpace(payload.RegionAppID)
	payload.RegionName = strings.TrimSpace(payload.RegionName)
	payload.TeamName = strings.TrimSpace(payload.TeamName)
	payload.TeamAlias = strings.TrimSpace(payload.TeamAlias)
	payload.AppName = strings.TrimSpace(payload.AppName)
	serviceAliases := normalizeStringList(append(payload.ServiceAliases, payload.ComponentAliases...))
	if payload.Namespace == "" {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "namespace is required"})
		return
	}
	syncAppID := payload.RegionAppID
	if syncAppID == "" {
		syncAppID = appID
	}
	metadata := model.RouteMappingMetadata{
		RegionName:  payload.RegionName,
		RegionAppID: syncAppID,
		AppID:       appID,
		TeamName:    payload.TeamName,
		TeamAlias:   payload.TeamAlias,
		AppName:     payload.AppName,
	}
	s.logger.WithFields(logrus.Fields{
		"namespace":       payload.Namespace,
		"app_id":          appID,
		"region_app_id":   syncAppID,
		"region_name":     payload.RegionName,
		"team_name":       payload.TeamName,
		"team_alias":      payload.TeamAlias,
		"app_name":        payload.AppName,
		"service_aliases": strings.Join(serviceAliases, ","),
	}).Debug("syncing app route-level http-logger")
	syncKey := s.appHTTPLoggerSyncKey(payload.Namespace, syncAppID, appID, serviceAliases)
	queued := s.markAppHTTPLoggerSync(syncKey, time.Now())
	if queued {
		s.startAppHTTPLoggerSync(payload.Namespace, syncAppID, appID, serviceAliases, metadata)
	}
	s.logger.WithFields(logrus.Fields{
		"namespace":       payload.Namespace,
		"app_id":          appID,
		"region_app_id":   syncAppID,
		"region_name":     payload.RegionName,
		"team_name":       payload.TeamName,
		"team_alias":      payload.TeamAlias,
		"app_name":        payload.AppName,
		"service_aliases": strings.Join(serviceAliases, ","),
		"queued":          queued,
	}).Debug("queued app route-level http-logger sync")
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data": map[string]interface{}{
			"namespace":       payload.Namespace,
			"app_id":          appID,
			"region_app_id":   syncAppID,
			"mode":            s.httpLoggerMode,
			"synced":          false,
			"queued":          queued,
			"pending":         true,
			"region_name":     payload.RegionName,
			"team_name":       payload.TeamName,
			"team_alias":      payload.TeamAlias,
			"app_name":        payload.AppName,
			"service_aliases": serviceAliases,
		},
	})
}

func (s *Server) appHTTPLoggerSyncKey(namespace, matchAppID, mappingAppID string, serviceAliases []string) string {
	return strings.Join([]string{
		strings.TrimSpace(namespace),
		strings.TrimSpace(matchAppID),
		strings.TrimSpace(mappingAppID),
		strings.Join(normalizeStringList(serviceAliases), ","),
	}, "\x00")
}

func (s *Server) markAppHTTPLoggerSync(key string, now time.Time) bool {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	if last, ok := s.appSyncs[key]; ok && now.Sub(last) < httpLoggerSyncTTL {
		return false
	}
	s.appSyncs[key] = now
	return true
}

func (s *Server) startAppHTTPLoggerSync(namespace, matchAppID, mappingAppID string, serviceAliases []string, metadata model.RouteMappingMetadata) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		var err error
		if appRouteMetadataSyncer, ok := s.httpLoggerSyncer.(HTTPLoggerAppRouteMetadataSyncer); ok {
			err = appRouteMetadataSyncer.SyncHTTPLoggerForAppRoutesWithMetadata(ctx, namespace, matchAppID, mappingAppID, serviceAliases, metadata)
		} else if appRouteSyncer, ok := s.httpLoggerSyncer.(HTTPLoggerAppRouteSyncer); ok {
			err = appRouteSyncer.SyncHTTPLoggerForAppRoutes(ctx, namespace, matchAppID, mappingAppID, serviceAliases)
		} else if appSyncer, ok := s.httpLoggerSyncer.(HTTPLoggerAppSyncer); ok {
			err = appSyncer.SyncHTTPLoggerForApp(ctx, namespace, matchAppID, mappingAppID)
		} else {
			err = s.httpLoggerSyncer.SyncHTTPLogger(ctx, namespace, matchAppID)
		}
		entry := s.logger.WithFields(logrus.Fields{
			"namespace":       namespace,
			"app_id":          mappingAppID,
			"region_app_id":   matchAppID,
			"region_name":     metadata.RegionName,
			"team_name":       metadata.TeamName,
			"team_alias":      metadata.TeamAlias,
			"app_name":        metadata.AppName,
			"service_aliases": strings.Join(serviceAliases, ","),
		})
		if err != nil {
			entry.WithError(err).Warn("background app http logger sync failed")
			return
		}
		entry.Debug("background app route-level http-logger sync completed")
	}()
}

func normalizeHTTPLoggerMode(mode string) string {
	mode = strings.ToLower(strings.TrimSpace(mode))
	switch mode {
	case "global", "manual", "route", "off":
		return mode
	default:
		return "global"
	}
}

func (s *Server) handleComponentRoutes(w http.ResponseWriter, r *http.Request) {
	id, suffix, ok := splitScopedPath(r.URL.Path, "/api/v1/components/")
	if !ok {
		http.NotFound(w, r)
		return
	}
	if suffix == "/overview" {
		s.handleOverview(w, r, model.AggregateScope{Kind: model.ScopeComponent, ID: id})
		return
	}
	if suffix == "/overview/trend" {
		s.handleOverviewTrend(w, r, model.AggregateScope{Kind: model.ScopeComponent, ID: id})
		return
	}
	if !strings.HasPrefix(suffix, "/internal-routes") {
		http.NotFound(w, r)
		return
	}
	s.handleTopRoutes(w, r, model.AggregateScope{Kind: model.ScopeComponent, ID: id}, "requests")
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request, scope model.AggregateScope) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.overviewService == nil {
		http.Error(w, "overview service is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.logger.WithFields(logrus.Fields{
		"scope_kind": scope.Kind,
		"scope_id":   scope.ID,
		"window":     window,
	}).Debug("querying overview")
	var overview model.Overview
	switch scope.Kind {
	case model.ScopePlatform:
		if hasEndTime {
			if atService, ok := s.overviewService.(OverviewAtService); ok {
				overview, err = atService.GetPlatformOverviewAt(r.Context(), window, endTime)
			} else {
				overview, err = s.overviewService.GetPlatformOverview(r.Context(), window)
			}
		} else {
			overview, err = s.overviewService.GetPlatformOverview(r.Context(), window)
		}
	case model.ScopeApp:
		if hasEndTime {
			if atService, ok := s.overviewService.(OverviewAtService); ok {
				overview, err = atService.GetAppOverviewAt(r.Context(), scope.ID, window, endTime)
			} else {
				overview, err = s.overviewService.GetAppOverview(r.Context(), scope.ID, window)
			}
		} else {
			overview, err = s.overviewService.GetAppOverview(r.Context(), scope.ID, window)
		}
	case model.ScopeComponent:
		if hasEndTime {
			if atService, ok := s.overviewService.(OverviewAtService); ok {
				overview, err = atService.GetComponentOverviewAt(r.Context(), scope.ID, window, endTime)
			} else {
				overview, err = s.overviewService.GetComponentOverview(r.Context(), scope.ID, window)
			}
		} else {
			overview, err = s.overviewService.GetComponentOverview(r.Context(), scope.ID, window)
		}
	default:
		err = fmt.Errorf("unsupported overview scope %s", scope.Kind)
	}
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"scope_kind": scope.Kind,
			"scope_id":   scope.ID,
			"window":     window,
		}).Warn("get overview failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     nil,
			"warnings": []string{"prometheus overview query is unavailable"},
			"meta": model.QueryMeta{
				Window:  window,
				Partial: true,
				Stale:   true,
			},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     overview,
		"warnings": []string{},
		"meta":     model.QueryMeta{Window: window},
	})
}

func (s *Server) handleOverviewTrend(w http.ResponseWriter, r *http.Request, scope model.AggregateScope) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.overviewService == nil {
		http.Error(w, "overview service is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.logger.WithFields(logrus.Fields{
		"scope_kind": scope.Kind,
		"scope_id":   scope.ID,
		"window":     window,
	}).Debug("querying overview trend")
	var (
		trend model.OverviewTrend
	)
	switch scope.Kind {
	case model.ScopePlatform:
		if hasEndTime {
			if atService, ok := s.overviewService.(OverviewAtService); ok {
				trend, err = atService.GetPlatformRealtimeTrendAt(r.Context(), window, endTime)
			} else {
				trend, err = s.overviewService.GetPlatformRealtimeTrend(r.Context(), window)
			}
		} else {
			trend, err = s.overviewService.GetPlatformRealtimeTrend(r.Context(), window)
		}
	case model.ScopeApp:
		if hasEndTime {
			if atService, ok := s.overviewService.(OverviewAtService); ok {
				trend, err = atService.GetAppRealtimeTrendAt(r.Context(), scope.ID, window, endTime)
			} else {
				trend, err = s.overviewService.GetAppRealtimeTrend(r.Context(), scope.ID, window)
			}
		} else {
			trend, err = s.overviewService.GetAppRealtimeTrend(r.Context(), scope.ID, window)
		}
	case model.ScopeComponent:
		if hasEndTime {
			if atService, ok := s.overviewService.(OverviewAtService); ok {
				trend, err = atService.GetComponentRealtimeTrendAt(r.Context(), scope.ID, window, endTime)
			} else {
				trend, err = s.overviewService.GetComponentRealtimeTrend(r.Context(), scope.ID, window)
			}
		} else {
			trend, err = s.overviewService.GetComponentRealtimeTrend(r.Context(), scope.ID, window)
		}
	default:
		err = fmt.Errorf("unsupported overview trend scope %s", scope.Kind)
	}
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"scope_kind": scope.Kind,
			"scope_id":   scope.ID,
			"window":     window,
		}).Warn("get overview trend failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     model.OverviewTrend{Scope: scope, Window: window, Points: []model.OverviewTrendPoint{}},
			"warnings": []string{"prometheus overview trend query is unavailable"},
			"meta": model.QueryMeta{
				Window:  window,
				Partial: true,
				Stale:   true,
			},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     trend,
		"warnings": []string{},
		"meta":     model.QueryMeta{Window: window},
	})
}

func (s *Server) handleAppRouteGroupRules(w http.ResponseWriter, r *http.Request, appID string) {
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if s.configStore == nil {
		http.Error(w, "config store is not configured", http.StatusServiceUnavailable)
		return
	}
	switch r.Method {
	case http.MethodGet:
		s.logger.WithField("app_id", appID).Debug("querying app route group rules")
		rules, err := s.configStore.GetRouteGroupRules(r.Context(), appID)
		if err != nil {
			s.logger.WithError(err).WithField("app_id", appID).Warn("get route group rules failed")
			http.Error(w, "get route group rules failed", http.StatusServiceUnavailable)
			return
		}
		if rules == nil {
			rules = []model.RouteGroupRule{}
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"data": rules})
	case http.MethodPut:
		var payload struct {
			Rules []model.RouteGroupRule `json:"rules"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "invalid route group rules payload"})
			return
		}
		if err := validateRouteGroupRules(payload.Rules); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
			return
		}
		s.logger.WithFields(logrus.Fields{
			"app_id":     appID,
			"rule_count": len(payload.Rules),
		}).Info("saving app route group rules")
		if err := s.configStore.SaveRouteGroupRules(r.Context(), appID, payload.Rules); err != nil {
			s.logger.WithError(err).WithFields(logrus.Fields{
				"app_id":     appID,
				"rule_count": len(payload.Rules),
			}).Warn("save route group rules failed")
			http.Error(w, "save route group rules failed", http.StatusServiceUnavailable)
			return
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{"data": payload.Rules})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleAppComponentSummary(w http.ResponseWriter, r *http.Request, appID string) {
	started := time.Now()
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	store, ok := s.queryStore.(AppComponentSummaryStore)
	if !ok || store == nil {
		http.Error(w, "component summary store is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	limit := parseLimit(r.URL.Query().Get("limit"), defaultSummaryLimit)
	s.logger.WithFields(logrus.Fields{
		"app_id": appID,
		"window": window,
		"limit":  limit,
	}).Debug("querying app component summaries")
	var items []model.AppComponentSummary
	if hasEndTime {
		if atStore, ok := store.(AppComponentSummaryAtStore); ok {
			items, err = atStore.ListAppComponentSummariesAt(r.Context(), appID, window, endTime, limit)
		} else {
			items, err = store.ListAppComponentSummaries(r.Context(), appID, window, limit)
		}
	} else {
		items, err = store.ListAppComponentSummaries(r.Context(), appID, window, limit)
	}
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"app_id":     appID,
			"window":     window,
			"limit":      limit,
			"elapsed_ms": time.Since(started).Milliseconds(),
		}).Warn("list app component summaries failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     []model.AppComponentSummary{},
			"warnings": []string{"redis app component summary is unavailable"},
			"meta":     model.QueryMeta{Window: window, Partial: true, Stale: true},
		})
		return
	}
	s.logger.WithFields(logrus.Fields{
		"app_id":        appID,
		"window":        window,
		"limit":         limit,
		"has_end_time":  hasEndTime,
		"end_time_unix": endTime.Unix(),
		"item_count":    len(items),
		"elapsed_ms":    time.Since(started).Milliseconds(),
	}).Info("listed app component summaries")
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     items,
		"warnings": []string{},
		"meta":     model.QueryMeta{Window: window},
	})
}

func (s *Server) handleTopRoutes(w http.ResponseWriter, r *http.Request, scope model.AggregateScope, sortBy string) {
	started := time.Now()
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if s.queryStore == nil {
		http.Error(w, "route group store is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	defaultLimit := defaultTopLimit
	if sortBy == "summary" {
		defaultLimit = defaultSummaryLimit
	}
	limit := parseLimit(r.URL.Query().Get("limit"), defaultLimit)
	s.logger.WithFields(logrus.Fields{
		"scope_kind": scope.Kind,
		"scope_id":   scope.ID,
		"window":     window,
		"limit":      limit,
		"sort_by":    sortBy,
	}).Debug("querying route group top")
	var items []model.RouteGroupItem
	if hasEndTime {
		if atStore, ok := s.queryStore.(RouteGroupAtQueryStore); ok {
			items, err = atStore.ListRouteGroupsAt(r.Context(), scope, window, endTime, limit, sortBy)
		} else {
			items, err = s.queryStore.ListRouteGroups(r.Context(), scope, window, limit, sortBy)
		}
	} else {
		items, err = s.queryStore.ListRouteGroups(r.Context(), scope, window, limit, sortBy)
	}
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"scope_kind": scope.Kind,
			"scope_id":   scope.ID,
			"window":     window,
			"limit":      limit,
			"sort_by":    sortBy,
		}).Warn("list route group top failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     []model.RouteGroupItem{},
			"warnings": []string{"redis route group snapshot is unavailable"},
			"meta": model.QueryMeta{
				Window:  window,
				Partial: true,
				Stale:   true,
			},
		})
		return
	}
	meta := model.QueryMeta{Window: window}
	if !hasEndTime || isNearCurrentEndTime(endTime) {
		if metaStore, ok := s.queryStore.(RouteGroupSnapshotMetaStore); ok {
			if snapshotMeta, err := metaStore.GetRouteGroupSnapshotMeta(r.Context(), scope, window, sortBy); err == nil {
				meta = snapshotMeta
			}
		}
	}
	elapsed := time.Since(started)
	endTimeUnix := int64(0)
	if hasEndTime {
		endTimeUnix = endTime.Unix()
	}
	resultEntry := s.logger.WithFields(logrus.Fields{
		"scope_kind":        scope.Kind,
		"scope_id":          scope.ID,
		"window":            window,
		"has_end_time":      hasEndTime,
		"end_time_unix":     endTimeUnix,
		"limit":             limit,
		"sort_by":           sortBy,
		"item_count":        len(items),
		"partial":           meta.Partial,
		"stale":             meta.Stale,
		"freshness_seconds": meta.FreshnessSeconds,
		"elapsed_ms":        elapsed.Milliseconds(),
	})
	if elapsed > topQuerySlowThreshold {
		resultEntry.Warn("slow route group top request")
	} else if scope.Kind == model.ScopeApp && len(items) == 0 {
		resultEntry.Warn("empty app route group top result")
	} else {
		resultEntry.Debug("listed route group top")
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     items,
		"meta":     meta,
		"warnings": []string{},
	})
}

func (s *Server) handleTopApps(w http.ResponseWriter, r *http.Request, scope model.AggregateScope, sortBy string) {
	started := time.Now()
	if !s.isLicensed() {
		http.Error(w, "plugin not authorized", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	store, ok := s.queryStore.(AppTrafficQueryStore)
	if !ok || store == nil {
		http.Error(w, "app traffic store is not configured", http.StatusServiceUnavailable)
		return
	}
	window, endTime, hasEndTime, err := parseWindowAndEndTime(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	limit := parseLimit(r.URL.Query().Get("limit"), defaultTopLimit)
	s.logger.WithFields(logrus.Fields{
		"scope_kind": scope.Kind,
		"scope_id":   scope.ID,
		"window":     window,
		"limit":      limit,
		"sort_by":    sortBy,
	}).Debug("querying app traffic top")
	var items []model.AppTrafficItem
	if hasEndTime {
		if atStore, ok := store.(AppTrafficAtQueryStore); ok {
			items, err = atStore.ListAppsAt(r.Context(), scope, window, endTime, limit, sortBy)
		} else {
			items, err = store.ListApps(r.Context(), scope, window, limit, sortBy)
		}
	} else {
		items, err = store.ListApps(r.Context(), scope, window, limit, sortBy)
	}
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"scope_kind": scope.Kind,
			"scope_id":   scope.ID,
			"window":     window,
			"limit":      limit,
			"sort_by":    sortBy,
		}).Warn("list app traffic top failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{
			"data":     []model.AppTrafficItem{},
			"warnings": []string{"redis app traffic buckets are unavailable"},
			"meta":     model.QueryMeta{Window: window, Partial: true, Stale: true},
		})
		return
	}
	if items == nil {
		items = []model.AppTrafficItem{}
	}
	meta := model.QueryMeta{Window: window}
	if !hasEndTime || isNearCurrentEndTime(endTime) {
		if metaStore, ok := s.queryStore.(AppTrafficSnapshotMetaStore); ok {
			if snapshotMeta, err := metaStore.GetAppTrafficSnapshotMeta(r.Context(), scope, window, sortBy); err == nil {
				meta = snapshotMeta
				meta.Window = window
			}
		}
	}
	elapsed := time.Since(started)
	endTimeUnix := int64(0)
	if hasEndTime {
		endTimeUnix = endTime.Unix()
	}
	suspiciousAppIDs := suspiciousAppTrafficIDs(items)
	resultEntry := s.logger.WithFields(logrus.Fields{
		"scope_kind":        scope.Kind,
		"scope_id":          scope.ID,
		"window":            window,
		"has_end_time":      hasEndTime,
		"end_time_unix":     endTimeUnix,
		"limit":             limit,
		"sort_by":           sortBy,
		"item_count":        len(items),
		"partial":           meta.Partial,
		"stale":             meta.Stale,
		"freshness_seconds": meta.FreshnessSeconds,
		"elapsed_ms":        elapsed.Milliseconds(),
	})
	if len(suspiciousAppIDs) > 0 {
		resultEntry = resultEntry.WithFields(logrus.Fields{
			"suspicious_app_id_count": len(suspiciousAppIDs),
			"suspicious_app_ids":      strings.Join(suspiciousAppIDs, ","),
		})
	}
	if elapsed > topQuerySlowThreshold {
		resultEntry.Warn("slow app traffic top request")
	} else if len(suspiciousAppIDs) > 0 {
		resultEntry.Warn("app traffic top returned suspicious app ids")
	} else {
		resultEntry.Debug("listed app traffic top")
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"data":     items,
		"meta":     meta,
		"warnings": []string{},
	})
}

func splitScopedPath(path, prefix string) (string, string, bool) {
	rest := strings.TrimPrefix(path, prefix)
	if rest == path || rest == "" {
		return "", "", false
	}
	parts := strings.SplitN(rest, "/", 2)
	if parts[0] == "" {
		return "", "", false
	}
	suffix := ""
	if len(parts) == 2 {
		suffix = "/" + parts[1]
	}
	return parts[0], suffix, true
}

func normalizeStringList(values []string) []string {
	seen := map[string]struct{}{}
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	return result
}

func isNearCurrentEndTime(endTime time.Time) bool {
	if endTime.IsZero() {
		return true
	}
	diff := time.Since(endTime)
	if diff < 0 {
		diff = -diff
	}
	return diff <= currentEndTimeMetaTolerance
}

func parseLimit(raw string, fallback int) int {
	if raw == "" {
		return fallback
	}
	value, err := strconv.Atoi(raw)
	if err != nil || value <= 0 {
		return fallback
	}
	if value > 200 {
		return 200
	}
	return value
}

func suspiciousAppTrafficIDs(items []model.AppTrafficItem) []string {
	seen := map[string]struct{}{}
	result := make([]string, 0)
	for _, item := range items {
		if !looksLikeRegionAppID(item.AppID) {
			continue
		}
		if item.RegionAppID != "" && item.RegionAppID != item.AppID {
			continue
		}
		if _, ok := seen[item.AppID]; ok {
			continue
		}
		seen[item.AppID] = struct{}{}
		result = append(result, item.AppID)
		if len(result) >= 5 {
			break
		}
	}
	return result
}

func looksLikeRegionAppID(value string) bool {
	value = strings.TrimSpace(value)
	if len(value) != 32 {
		return false
	}
	for _, ch := range value {
		if (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F') {
			continue
		}
		return false
	}
	return true
}

func parseWindowAndEndTime(r *http.Request) (model.Window, time.Time, bool, error) {
	window, err := model.ParseWindow(r.URL.Query().Get("window"))
	if err != nil {
		return "", time.Time{}, false, err
	}
	rawEndTime := strings.TrimSpace(r.URL.Query().Get("end_time"))
	if rawEndTime == "" {
		return window, time.Time{}, false, nil
	}
	unixValue, err := strconv.ParseInt(rawEndTime, 10, 64)
	if err != nil || unixValue <= 0 {
		return "", time.Time{}, false, fmt.Errorf("invalid end_time %q", rawEndTime)
	}
	if unixValue > 1_000_000_000_000 {
		unixValue = unixValue / 1000
	}
	return window, time.Unix(unixValue, 0), true, nil
}

func validateRouteGroupRules(rules []model.RouteGroupRule) error {
	if len(rules) > 200 {
		return fmt.Errorf("too many route group rules")
	}
	for _, rule := range rules {
		if strings.TrimSpace(rule.Prefix) == "" {
			return fmt.Errorf("route group rule prefix is required")
		}
		if strings.TrimSpace(rule.Group) == "" {
			return fmt.Errorf("route group rule group is required")
		}
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		fmt.Fprintf(w, `{"error":"encode response failed"}`)
	}
}

func decodeAccessLogs(body io.Reader) ([]model.ApisixAccessLog, error) {
	payload, err := io.ReadAll(body)
	if err != nil {
		return nil, fmt.Errorf("read collector payload: %w", err)
	}
	var logs []model.ApisixAccessLog
	if err := json.Unmarshal(payload, &logs); err == nil {
		return logs, nil
	}
	var single model.ApisixAccessLog
	if err := json.Unmarshal(payload, &single); err == nil {
		return []model.ApisixAccessLog{single}, nil
	}
	return nil, fmt.Errorf("collector payload must be a JSON object or array")
}

func isRequestBodyTooLarge(message string) bool {
	return strings.Contains(message, "http: request body too large")
}

func (s *Server) isLicensed() bool {
	if os.Getenv("NM_SKIP_LICENSE_CHECK") == "true" {
		return true
	}
	return s.checker == nil || s.checker.IsValid()
}
