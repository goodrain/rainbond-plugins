package kube

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type referencePodSpec struct {
	Containers []podImage `json:"containers"`
	Init       []podImage `json:"initContainers"`
	Ephemeral  []podImage `json:"ephemeralContainers"`
}
type referenceTemplate struct {
	Spec referencePodSpec `json:"spec"`
}
type referenceWorkload struct {
	Metadata objectMeta `json:"metadata"`
	Spec     struct {
		referencePodSpec
		Template    *referenceTemplate `json:"template"`
		JobTemplate *struct {
			Spec struct {
				Template *referenceTemplate `json:"template"`
			} `json:"spec"`
		} `json:"jobTemplate"`
	} `json:"spec"`
	Status struct {
		Containers []podImageStatus `json:"containerStatuses"`
		Init       []podImageStatus `json:"initContainerStatuses"`
		Ephemeral  []podImageStatus `json:"ephemeralContainerStatuses"`
	} `json:"status"`
}

var referenceImagePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]*(?:@sha256:[a-fA-F0-9]{64})?$`)

// referenceWorkloadPages binds all pages of a kind to one Kubernetes list
// resourceVersion. It fails closed on incomplete pagination or malformed input.
func (p *Provider) referenceWorkloadPages(ctx context.Context, path string) ([]referenceWorkload, error) {
	var all []referenceWorkload
	cursor, revision := "", ""
	cursors := map[string]bool{}
	uids := map[string]bool{}
	for page := 0; page < 100; page++ {
		var result struct {
			Metadata struct {
				Continue string `json:"continue"`
				Version  string `json:"resourceVersion"`
			} `json:"metadata"`
			Items []referenceWorkload `json:"items"`
		}
		query := url.Values{"limit": {"500"}}
		if cursor != "" {
			query.Set("continue", cursor)
		}
		if err := p.get(ctx, path+"?"+query.Encode(), &result); err != nil {
			return nil, err
		}
		if result.Items == nil || result.Metadata.Version == "" || (page > 0 && revision != result.Metadata.Version) {
			return nil, errors.New("workload reference snapshot incomplete")
		}
		revision = result.Metadata.Version
		for _, item := range result.Items {
			meta := item.Metadata
			if meta.UID == "" || meta.Name == "" || meta.Namespace == "" || uids[meta.UID] {
				return nil, errors.New("workload identity incomplete")
			}
			uids[meta.UID] = true
			all = append(all, item)
		}
		if len(all) > 20000 {
			return nil, errors.New("workload reference limit exceeded")
		}
		cursor = result.Metadata.Continue
		if cursor == "" {
			return all, nil
		}
		if cursors[cursor] {
			return nil, errors.New("workload reference pagination repeated")
		}
		cursors[cursor] = true
	}
	return nil, errors.New("workload reference pagination incomplete")
}

// Workload templates protect images even when replicas=0, CronJobs are suspended,
// or Jobs are finished. These positive references are NOT proof of complete
// business references: Console history, custom resources and external consumers
// still require their own authoritative coverage.
func (p *Provider) workloadReferences(ctx context.Context) ([]cleanup.Resource, cleanup.SourceReport) {
	report := cleanup.SourceReport{Source: "platform_workload_references", Category: "registry_unreferenced", Status: "ready", Reason: "workload_reference_snapshot_only", ObservedAt: time.Now().UTC()}
	kinds := []struct{ kind, path string }{
		{"Pod", "/api/v1/pods"}, {"ReplicationController", "/api/v1/replicationcontrollers"},
		{"Deployment", "/apis/apps/v1/deployments"}, {"StatefulSet", "/apis/apps/v1/statefulsets"},
		{"DaemonSet", "/apis/apps/v1/daemonsets"}, {"ReplicaSet", "/apis/apps/v1/replicasets"},
		{"Job", "/apis/batch/v1/jobs"}, {"CronJob", "/apis/batch/v1/cronjobs"},
	}
	var resources []cleanup.Resource
	for _, kind := range kinds {
		items, err := p.referenceWorkloadPages(ctx, kind.path)
		failed := err != nil
		for _, item := range items {
			spec := item.Spec.referencePodSpec
			if kind.kind == "CronJob" {
				if item.Spec.JobTemplate == nil || item.Spec.JobTemplate.Spec.Template == nil {
					failed = true
					continue
				}
				spec = item.Spec.JobTemplate.Spec.Template.Spec
			} else if kind.kind != "Pod" {
				if item.Spec.Template == nil {
					failed = true
					continue
				}
				spec = item.Spec.Template.Spec
			}
			if len(spec.Containers) == 0 {
				failed = true
				continue
			}
			images := map[string]bool{}
			valid := true
			containers := append(append(append([]podImage{}, spec.Containers...), spec.Init...), spec.Ephemeral...)
			for _, container := range containers {
				if len(container.Image) > 2048 || strings.Contains(container.Image, "//") || !referenceImagePattern.MatchString(container.Image) {
					valid = false
					break
				}
				images[container.Image] = true
			}
			if !valid {
				failed = true
				continue
			}
			if kind.kind == "Pod" {
				statuses := append(append(append([]podImageStatus{}, item.Status.Containers...), item.Status.Init...), item.Status.Ephemeral...)
				for _, status := range statuses {
					if resolved := imageDigest(status.ImageID); resolved != "" {
						images[resolved] = true
					} else if status.ImageID != "" {
						failed = true
					}
				}
			}
			meta := item.Metadata
			name := meta.Namespace + " / " + kind.kind + " / " + meta.Name
			id := "workload:" + p.region + ":" + kind.kind + ":" + meta.UID
			row := cleanup.Resource{ID: id, Cluster: p.region, Category: "nodeResources", ResourceType: "workload_reference", Name: name, Observed: true, Protection: "referenced", References: []cleanup.Reference{{Key: id, Kind: "workload", Name: name}}}
			for image := range images {
				row.Images = append(row.Images, image)
			}
			sort.Strings(row.Images)
			resources = append(resources, row)
		}
		if failed {
			report.Status = "partial"
			report.Reason = "workload_reference_incomplete"
			report.FailedScopes = append(report.FailedScopes, kind.kind)
		}
	}
	count := len(resources)
	report.Count = &count
	return resources, report
}
