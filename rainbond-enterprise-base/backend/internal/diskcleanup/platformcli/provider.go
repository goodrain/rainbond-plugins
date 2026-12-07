package platformcli

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type Provider struct {
	reader             Reader
	enterprise, region string
	mu                 sync.Mutex
	reports            []cleanup.SourceReport
}

var imageReference = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:@sha256:[a-fA-F0-9]{64})?$`)

func safeImageReference(value string) bool {
	return len(value) <= 2048 && !strings.Contains(value, "://") && imageReference.MatchString(value)
}

func New(enterprise, region string) (*Provider, error) {
	if enterprise == "" || region == "" {
		return nil, cleanup.ErrInvalid
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, ErrRead
	}
	launcher := filepath.Join(home, ".rainbond/bin/rainskills-tools.js")
	if info, err := os.Stat(launcher); err != nil || !info.Mode().IsRegular() {
		return nil, ErrRead
	}
	node, err := exec.LookPath("node")
	if err != nil {
		return nil, ErrRead
	}
	return &Provider{reader: CommandReader{Node: node, Launcher: launcher}, enterprise: enterprise, region: region}, nil
}

// Typed projections deliberately omit app_template, environment, connection and auth fields.
type regionRow struct {
	Name  string `json:"region_name"`
	Alias string `json:"region_alias"`
}
type appRow struct {
	ID     int64  `json:"app_id"`
	Name   string `json:"app_name"`
	Team   string `json:"team_name"`
	Region string `json:"region_name"`
}
type modelRow struct {
	ID       string `json:"app_id"`
	Name     string `json:"app_name"`
	Versions []struct {
		Version string `json:"version"`
	} `json:"versions_info"`
}
type versionRow struct {
	ID         int64  `json:"ID"`
	SnapshotID int64  `json:"version_id"`
	Version    string `json:"version"`
	Region     string `json:"region_name"`
}
type componentRow struct {
	ID     string `json:"service_id"`
	Name   string `json:"service_cname"`
	Region string `json:"service_region"`
}
type podRow struct {
	Name string `json:"pod_name"`
}
type podDetail struct {
	Name       string `json:"name"`
	Node       string `json:"node"`
	Namespace  string `json:"namespace"`
	Version    string `json:"version"`
	Containers []struct {
		Name  string `json:"container_name"`
		Image string `json:"image"`
		State string `json:"state"`
	} `json:"containers"`
}
type nodeRow struct {
	Name string `json:"name"`
}
type nodeDetail struct {
	Name     string   `json:"name"`
	Capacity *float64 `json:"cap_root_partition"`
	Used     *float64 `json:"req_root_partition"`
}

func pages[T any](ctx context.Context, p *Provider, tool string, args map[string]any) ([]T, error) {
	result := []T{}
	for page := 1; page <= 200; page++ {
		input := map[string]any{}
		for k, v := range args {
			input[k] = v
		}
		input["page"] = page
		input["page_size"] = 100
		var response struct {
			Items []T  `json:"items"`
			Total *int `json:"total"`
		}
		if err := p.reader.Read(ctx, tool, input, &response); err != nil {
			return nil, err
		}
		if response.Items == nil || response.Total == nil || *response.Total < 0 {
			return nil, ErrRead
		}
		result = append(result, response.Items...)
		if len(result) > 20000 {
			return nil, ErrRead
		}
		if len(result) >= *response.Total {
			return result, nil
		}
		if len(response.Items) == 0 {
			return nil, ErrRead
		}
	}
	return nil, ErrRead
}

func (p *Provider) Clusters(ctx context.Context) ([]cleanup.Cluster, error) {
	regions, err := pages[regionRow](ctx, p, "rainbond_query_regions", map[string]any{"enterprise_id": p.enterprise})
	if err != nil {
		return nil, err
	}
	for _, region := range regions {
		if region.Name == p.region {
			return []cleanup.Cluster{{ID: region.Name, Name: region.Alias}}, nil
		}
	}
	return nil, cleanup.ErrNotFound
}
func (p *Provider) CheckOperation(context.Context, string, string, string) error {
	return cleanup.ErrUnsupported
}
func (p *Provider) ApplyPolicy(context.Context, string, string, cleanup.Rule) error {
	return cleanup.ErrUnsupported
}
func (p *Provider) Delete(context.Context, string, []cleanup.Resource) (cleanup.DeleteResult, error) {
	return cleanup.DeleteResult{}, cleanup.ErrUnsupported
}

func gib(value *float64) (uint64, bool) {
	if value == nil || math.IsNaN(*value) || math.IsInf(*value, 0) || *value < 0 || *value >= float64(^uint64(0))/(1<<30) {
		return 0, false
	}
	return uint64(math.Round(*value * (1 << 30))), true
}

func (p *Provider) Overview(ctx context.Context, cluster string) (cleanup.Overview, error) {
	if cluster != p.region {
		return cleanup.Overview{}, cleanup.ErrNotFound
	}
	if _, err := p.Clusters(ctx); err != nil {
		return cleanup.Overview{}, err
	}
	o := cleanup.Overview{Cluster: cluster, ReadOnly: true, Status: "partial", ObservedAt: time.Now().UTC()}
	for category := range cleanup.DefaultRules() {
		o.Capabilities = append(o.Capabilities, cleanup.Capability{Category: category, Status: "read_only", Reason: "platform read-only source"})
	}
	var nodes struct {
		Nodes  []nodeRow `json:"nodes"`
		Region string    `json:"region_name"`
	}
	if err := p.reader.Read(ctx, "rainbond_query_region_nodes", map[string]any{"region_name": cluster}, &nodes); err != nil {
		return o, err
	}
	if nodes.Nodes == nil || nodes.Region != cluster {
		return o, ErrRead
	}
	o.Nodes = len(nodes.Nodes)
	var capacity, used uint64
	measured := 0
	for _, node := range nodes.Nodes {
		if node.Name == "" {
			return o, ErrRead
		}
		var detail nodeDetail
		if err := p.reader.Read(ctx, "rainbond_get_region_node_detail", map[string]any{"region_name": cluster, "node_name": node.Name}, &detail); err != nil {
			return o, err
		}
		cap, capOK := gib(detail.Capacity)
		value, usedOK := gib(detail.Used)
		if !capOK || !usedOK || cap == 0 || value > cap || ^uint64(0)-capacity < cap || ^uint64(0)-used < value {
			continue
		}
		capacity += cap
		used += value
		measured++
	}
	if measured > 0 {
		available := capacity - used
		o.CapacityBytes = &capacity
		o.UsedBytes = used
		o.AvailableBytes = &available
	} else {
		o.Status = "unknown"
	}
	p.mu.Lock()
	o.Sources = append([]cleanup.SourceReport{}, p.reports...)
	p.mu.Unlock()
	status, reason := "ready", "platform_root_metrics_only"
	if measured != len(nodes.Nodes) {
		status = "partial"
		reason = "platform_metrics_incomplete"
	}
	o.Sources = append([]cleanup.SourceReport{{Source: "platform_node_metrics", Category: "nodeResources", Status: status, Reason: reason, Count: &measured, ObservedAt: o.ObservedAt}}, o.Sources...)
	return o, nil
}

func identifier(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return hex.EncodeToString(sum[:])
}
func resource(cluster, id, category, kind, name, owner, source string, at time.Time) cleanup.Resource {
	known := false
	return cleanup.Resource{ID: id, Cluster: cluster, Category: category, ResourceType: kind, Name: name, Owner: owner, Source: source, Observed: true, ObservedAt: &at, SizeKnown: &known, UsageStatus: "unknown", Protection: "reference_unknown", Decision: "protected", Actions: []cleanup.Reference{}}
}

func (p *Provider) Inventory(ctx context.Context, cluster string) ([]cleanup.Resource, error) {
	if cluster != p.region {
		return nil, cleanup.ErrNotFound
	}
	if _, err := p.Clusters(ctx); err != nil {
		return nil, err
	} // Verify the current authorized enterprise before every scan.
	rows := []cleanup.Resource{}
	seen := map[string]int{}
	now := time.Now().UTC()
	failures := map[string][]string{}
	add := func(row cleanup.Resource) {
		if n, ok := seen[row.ID]; ok {
			rows[n].References = append(rows[n].References, row.References...)
			if row.UsageStatus == "running" {
				rows[n].UsageStatus = "running"
			}
			return
		}
		seen[row.ID] = len(rows)
		rows = append(rows, row)
	}
	models, err := pages[modelRow](ctx, p, "rainbond_query_local_app_models", map[string]any{"enterprise_id": p.enterprise})
	if err != nil {
		return nil, err
	}
	for _, model := range models {
		if model.ID == "" {
			return nil, ErrRead
		}
		for _, version := range model.Versions {
			if version.Version == "" {
				continue
			}
			add(resource(cluster, identifier(cluster, "template_metadata", model.ID, version.Version), "templates", "template_version", model.Name+" / "+version.Version, model.Name, "platform_templates", now))
		}
	}

	apps, err := pages[appRow](ctx, p, "rainbond_query_apps", map[string]any{"enterprise_id": p.enterprise})
	if err != nil {
		return nil, err
	}
	for _, app := range apps {
		if app.Region != cluster {
			continue
		}
		if app.ID <= 0 || app.Team == "" {
			return nil, ErrRead
		}
		contextArgs := map[string]any{"team_name": app.Team, "region_name": cluster, "app_id": app.ID}
		var snapshots struct {
			Items []versionRow `json:"items"`
		}
		if err := p.reader.Read(ctx, "rainbond_list_app_version_snapshots", contextArgs, &snapshots); err != nil {
			if !errors.Is(err, ErrSourcePartial) {
				return nil, err
			}
			failures["platform_snapshots"] = append(failures["platform_snapshots"], app.Name)
		} else if snapshots.Items == nil {
			failures["platform_snapshots"] = append(failures["platform_snapshots"], app.Name)
		}
		for _, version := range snapshots.Items {
			if version.SnapshotID <= 0 || version.Version == "" {
				return nil, ErrRead
			}
			add(resource(cluster, identifier(cluster, "template", fmt.Sprint(version.SnapshotID)), "templates", "application_snapshot", app.Name+" / "+version.Version, app.Name, "platform_snapshots", now))
		}
		components, err := pages[componentRow](ctx, p, "rainbond_query_components", map[string]any{"enterprise_id": p.enterprise, "app_id": app.ID})
		if err != nil {
			if !errors.Is(err, ErrSourcePartial) {
				return nil, err
			}
			failures["platform_workload_images"] = append(failures["platform_workload_images"], app.Name)
			continue
		}
		for _, component := range components {
			if component.ID == "" || component.Region != cluster {
				return nil, ErrRead
			}
			args := map[string]any{"team_name": app.Team, "region_name": cluster, "app_id": app.ID, "service_id": component.ID}
			var pods struct {
				Items []podRow `json:"items"`
			}
			if err := p.reader.Read(ctx, "rainbond_get_component_pods", args, &pods); err != nil {
				if !errors.Is(err, ErrSourcePartial) {
					return nil, err
				}
				failures["platform_workload_images"] = append(failures["platform_workload_images"], app.Name+" / "+component.Name)
				continue
			}
			if pods.Items == nil {
				failures["platform_workload_images"] = append(failures["platform_workload_images"], app.Name+" / "+component.Name)
				continue
			}
			for _, pod := range pods.Items {
				if pod.Name == "" {
					return nil, ErrRead
				}
				args["pod_name"] = pod.Name
				var detail podDetail
				if err := p.reader.Read(ctx, "rainbond_get_pod_detail", args, &detail); err != nil {
					if !errors.Is(err, ErrSourcePartial) {
						return nil, err
					}
					failures["platform_workload_images"] = append(failures["platform_workload_images"], pod.Name)
					continue
				}
				if detail.Name != pod.Name || detail.Containers == nil {
					failures["platform_workload_images"] = append(failures["platform_workload_images"], pod.Name)
					continue
				}
				images := []string{}
				for n, container := range detail.Containers {
					if !safeImageReference(container.Image) {
						failures["platform_workload_images"] = append(failures["platform_workload_images"], pod.Name)
						continue
					}
					images = append(images, container.Image)
					row := resource(cluster, identifier(cluster, "pod-image", detail.Node, container.Image), "nodeResources", "workload_image_reference", container.Image, app.Name+" / "+component.Name, "platform_workload_images", now)
					row.Node = detail.Node
					if row.Node == "" {
						row.Node = "unscheduled"
					}
					row.Images = []string{container.Image}
					row.UsageStatus = "referenced"
					row.Protection = "referenced"
					if strings.EqualFold(container.State, "running") {
						row.UsageStatus = "running"
						row.Protection = "running"
					}
					row.References = []cleanup.Reference{{Key: pod.Name + "/" + fmt.Sprint(n), Kind: "workload", Name: app.Name + " / " + component.Name + " / " + pod.Name}}
					add(row)
				}
				if detail.Version != "" {
					row := resource(cluster, identifier(cluster, "deployment", component.ID, detail.Version), "rollbacks", "observed_deployment_version", app.Name+" / "+component.Name+" / "+detail.Version, app.Name, "platform_observed_versions", now)
					row.Images = images
					row.UsageStatus = "referenced"
					row.Protection = "referenced"
					add(row)
				}
			}
		}
		if len(rows) > 20000 {
			return nil, ErrRead
		}
	}
	reports := []cleanup.SourceReport{}
	for _, entry := range [][3]string{{"platform_templates", "templates", "platform_template_metadata_only"}, {"platform_snapshots", "templates", "platform_snapshot_metadata_only"}, {"platform_workload_images", "nodeResources", "platform_running_images_only"}, {"platform_observed_versions", "rollbacks", "platform_deployment_history_incomplete"}} {
		count := 0
		for _, row := range rows {
			if row.Source == entry[0] {
				count++
			}
		}
		reports = append(reports, cleanup.SourceReport{Source: entry[0], Category: entry[1], Status: "partial", Reason: entry[2], Count: &count, FailedScopes: failures[entry[0]], ObservedAt: now})
	}
	for _, entry := range [][2]string{{"node_build_cache", "nodeResources"}, {"node_dependency_cache", "nodeResources"}, {"node_archived_logs", "nodeResources"}, {"registry_catalog", "registry_unreferenced"}, {"managed_objects", "uploads"}, {"log_retention", "logs"}} {
		reports = append(reports, cleanup.SourceReport{Source: entry[0], Category: entry[1], Status: "unsupported", Reason: "platform_cli_source_not_exposed", ObservedAt: now})
	}
	p.mu.Lock()
	p.reports = reports
	p.mu.Unlock()
	sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
	return rows, nil
}
