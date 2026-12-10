package nodeprobe

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var reportSources = []string{"cri_images", "node_build_cache", "node_dependency_cache", "node_archived_logs"}

// CacheReportScope contains canonical cache nodes verified during the current scan.
// Other source types still require all expected cluster nodes.
type CacheReportScope struct {
	ScanID string
	Nodes  map[string]bool
}

// ReadReports consumes a trusted, operator-mounted directory, never an HTTP path.
// Every expected node must have a fresh matching report; shared cache IDs are deduplicated.
func ReadReports(ctx context.Context, dir, region string, expected map[string]bool, now time.Time) ([]cleanup.Resource, []cleanup.SourceReport, map[string]bool) {
	return ReadReportsWithCacheScope(ctx, dir, region, expected, now, nil)
}

// ReadReportsWithCacheScope accounts for shared cache storage without reducing
// CRI, dependency or log coverage requirements.
func ReadReportsWithCacheScope(ctx context.Context, dir, region string, expected map[string]bool, now time.Time, scope *CacheReportScope) ([]cleanup.Resource, []cleanup.SourceReport, map[string]bool) {
	reports := map[string]Report{}
	invalid := false
	root, err := os.OpenRoot(dir)
	if err != nil {
		invalid = true
	} else {
		defer root.Close()
		entries, readErr := fs.ReadDir(root.FS(), ".")
		if readErr != nil || len(entries) > 2000 {
			invalid = true
		} else {
			for _, entry := range entries {
				if ctx.Err() != nil {
					invalid = true
					break
				}
				if !strings.HasSuffix(entry.Name(), ".json") {
					continue
				}
				if entry.Type()&os.ModeSymlink != 0 || entry.IsDir() {
					invalid = true
					continue
				}
				file, openErr := root.Open(entry.Name())
				if openErr != nil {
					invalid = true
					continue
				}
				data, readErr := io.ReadAll(io.LimitReader(file, (32<<20)+1))
				file.Close()
				var report Report
				if readErr != nil || len(data) > 32<<20 || json.Unmarshal(data, &report) != nil {
					invalid = true
					continue
				}
				cacheOnly := true
				for _, source := range report.Sources {
					if source.Source != "node_build_cache" && source.Status != "not_configured" {
						cacheOnly = false
					}
				}
				if scope != nil && report.ScanID != scope.ScanID && (cacheOnly || report.ScanID != "") {
					continue
				}
				if report.Version != 1 || report.Region != region || !expected[report.NodeUID] || report.Node == "" || report.ObservedAt.IsZero() || now.Sub(report.ObservedAt) > 5*time.Minute || report.ObservedAt.After(now.Add(5*time.Second)) {
					invalid = true
					continue
				}
				valid := true
				ids := map[string]bool{}
				for _, r := range report.Resources {
					if r.ID == "" || ids[r.ID] || r.NodeUID != report.NodeUID || r.Cluster != region || (r.Category != "nodeResources" && !(r.Category == "uploads" && r.ResourceType == "node_upload_package" && (r.Source == "node_upload_events" || r.Source == "node_upload_components"))) {
						valid = false
					}
					if r.ManagedTarget != nil && !validManagedResource(r) {
						valid = false
					}
					ids[r.ID] = true
				}
				if !valid {
					invalid = true
					continue
				}
				seenSources := map[string]bool{}
				for _, source := range report.Sources {
					if seenSources[source.Source] {
						invalid = true
						continue
					}
					seenSources[source.Source] = true
					if scope != nil && source.Source == "node_build_cache" && (report.ScanID != scope.ScanID || !scope.Nodes[report.NodeUID]) {
						continue
					}
					key := report.NodeUID + "\x00" + source.Source
					if old, exists := reports[key]; exists {
						if source.Status == "not_configured" {
							continue
						}
						if old.Sources[0].Status != "not_configured" {
							invalid = true
							continue
						}
					}
					projected := report
					projected.Sources = []cleanup.SourceReport{source}
					reports[key] = projected
				}
			}
		}
	}
	resources := map[string]cleanup.Resource{}
	criNodes := map[string]bool{}
	sources := []cleanup.SourceReport{}
	observedSources := append([]string{}, reportSources...)
	for _, source := range []string{"node_upload_events", "node_upload_components"} {
		for node := range expected {
			if _, ok := reports[node+"\x00"+source]; ok {
				observedSources = append(observedSources, source)
				break
			}
		}
	}
	for _, source := range observedSources {
		status, reason := "ready", ""
		seen := 0
		anyKnown := false
		sourceExpected := expected
		if scope != nil && source == "node_build_cache" {
			sourceExpected = scope.Nodes
			for node := range sourceExpected {
				if !expected[node] {
					invalid = true
				}
			}
		}
		allUnconfigured := len(sourceExpected) > 0
		for node := range sourceExpected {
			report, ok := reports[node+"\x00"+source]
			if !ok {
				status = "partial"
				reason = "node_report_missing"
				allUnconfigured = false
				continue
			}
			found := false
			for _, s := range report.Sources {
				if s.Source == source {
					found = true
					seen++
					anyKnown = anyKnown || s.Count != nil
					allUnconfigured = allUnconfigured && s.Status == "not_configured"
					if s.Status != "ready" {
						status = "partial"
						reason = "node_report_partial"
					}
					if source == "cri_images" && (s.Status == "ready" || s.Status == "partial") {
						criNodes[node] = true
					}
				}
			}
			if !found {
				status = "partial"
				reason = "node_report_partial"
				allUnconfigured = false
				continue
			}
			for _, r := range report.Resources {
				if r.Source != source {
					continue
				}
				r.UnusedSince = nil
				r.Actions = []cleanup.Reference{}
				r.Decision = "protected"
				if r.Protection != "system" && r.Protection != "running" && r.Protection != "referenced" {
					r.Protection = "reference_unknown"
				}
				if old, exists := resources[r.ID]; exists {
					if old.SizeBytes != r.SizeBytes {
						status = "partial"
						reason = "node_report_partial"
					}
					if old.ObservedAt != nil && r.ObservedAt != nil && !r.ObservedAt.After(*old.ObservedAt) {
						continue
					}
				}
				resources[r.ID] = r
			}
		}
		var count *int
		if anyKnown {
			n := 0
			for _, r := range resources {
				if r.Source == source {
					n++
				}
			}
			count = &n
		} else {
			status = "unavailable"
			reason = "node_report_missing"
		}
		if allUnconfigured {
			status = "not_configured"
			reason = "node_reader_required"
			count = nil
		}
		if invalid {
			status = "partial"
			reason = "node_report_invalid"
			if seen == 0 {
				status = "unavailable"
			}
		}
		category := "nodeResources"
		if source == "node_upload_events" || source == "node_upload_components" {
			category = "uploads"
		}
		sources = append(sources, cleanup.SourceReport{Source: source, Category: category, Status: status, Reason: reason, Count: count, ObservedAt: now})
	}
	rows := []cleanup.Resource{}
	for _, r := range resources {
		rows = append(rows, r)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
	return rows, sources, criNodes
}
