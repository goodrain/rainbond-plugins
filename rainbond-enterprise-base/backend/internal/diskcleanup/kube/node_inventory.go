package kube

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type objectMeta struct {
	Name      string `json:"name"`
	UID       string `json:"uid"`
	Namespace string `json:"namespace"`
}
type inventoryNode struct {
	Metadata objectMeta `json:"metadata"`
	Status   struct {
		Images []struct {
			Names     []string `json:"names"`
			SizeBytes *uint64  `json:"sizeBytes"`
		} `json:"images"`
		NodeInfo struct {
			Runtime string `json:"containerRuntimeVersion"`
		} `json:"nodeInfo"`
	} `json:"status"`
}
type podImage struct {
	Name  string `json:"name"`
	Image string `json:"image"`
}
type podImageStatus struct {
	Image   string `json:"image"`
	ImageID string `json:"imageID"`
	State   struct {
		Running *struct{} `json:"running"`
	} `json:"state"`
}
type inventoryPod struct {
	Metadata objectMeta `json:"metadata"`
	Spec     struct {
		Node       string     `json:"nodeName"`
		Containers []podImage `json:"containers"`
		Init       []podImage `json:"initContainers"`
		Ephemeral  []podImage `json:"ephemeralContainers"`
	} `json:"spec"`
	Status struct {
		Containers []podImageStatus `json:"containerStatuses"`
		Init       []podImageStatus `json:"initContainerStatuses"`
		Ephemeral  []podImageStatus `json:"ephemeralContainerStatuses"`
	} `json:"status"`
}

// Only typed, non-secret fields are decoded; arbitrary Pod specs are never returned.
func readPages[T any](ctx context.Context, p *Provider, path string) ([]T, error) {
	items := []T{}
	cursor := ""
	seen := map[string]bool{}
	for page := 0; page < 100; page++ {
		var response struct {
			Items    []T `json:"items"`
			Metadata struct {
				Continue string `json:"continue"`
			} `json:"metadata"`
		}
		query := url.Values{"limit": []string{"500"}}
		if cursor != "" {
			query.Set("continue", cursor)
		}
		if err := p.get(ctx, path+"?"+query.Encode(), &response); err != nil {
			return nil, err
		}
		if response.Items == nil {
			return nil, errors.New("inventory list missing items")
		}
		items = append(items, response.Items...)
		if len(items) > 20000 {
			return nil, errors.New("inventory exceeds resource limit")
		}
		cursor = response.Metadata.Continue
		if cursor == "" {
			return items, nil
		}
		if seen[cursor] {
			return nil, errors.New("inventory continuation repeated")
		}
		seen[cursor] = true
	}
	return nil, errors.New("inventory pagination incomplete")
}

func imageDigest(image string) string {
	if at := strings.LastIndex(image, "@"); at >= 0 {
		image = image[at+1:]
	}
	for _, prefix := range []string{"docker-pullable://", "docker://", "containerd://", "cri-o://"} {
		image = strings.TrimPrefix(image, prefix)
	}
	if !strings.HasPrefix(image, "sha256:") || len(image) != 71 {
		return ""
	}
	if _, err := hex.DecodeString(strings.TrimPrefix(image, "sha256:")); err != nil {
		return ""
	}
	return image
}

func (p *Provider) nodeInventory(ctx context.Context) ([]cleanup.Resource, cleanup.SourceReport) {
	now := time.Now().UTC()
	report := cleanup.SourceReport{Source: "kubernetes_node_images", Category: "nodeResources", Status: "unavailable", Reason: "node_inventory_unavailable", ObservedAt: now}
	nodes, err := readPages[inventoryNode](ctx, p, "/api/v1/nodes")
	if err != nil {
		return nil, report
	}
	pods, podErr := readPages[inventoryPod](ctx, p, "/api/v1/pods")
	// Node.status.images is a kubelet-reported subset, not a complete CRI inventory.
	report.Status = "partial"
	report.Reason = "node_image_list_partial"
	if podErr != nil {
		report.Reason = "pod_inventory_unavailable"
	}
	rows := []cleanup.Resource{}
	seen := map[string]bool{}
	for _, node := range nodes {
		if node.Metadata.Name == "" || node.Metadata.UID == "" {
			report.Reason = "node_identity_incomplete"
			continue
		}
		for _, image := range node.Status.Images {
			names := append([]string{}, image.Names...)
			sort.Strings(names)
			if len(names) == 0 {
				continue
			}
			digest := ""
			aliases := map[string]bool{}
			for _, name := range names {
				aliases[name] = true
				if value := imageDigest(name); value != "" {
					digest = value
				}
			}
			identity := digest
			if identity == "" {
				identity = strings.Join(names, "\x00")
			}
			sum := sha256.Sum256([]byte(p.region + "\x00" + node.Metadata.UID + "\x00" + identity))
			id := hex.EncodeToString(sum[:])
			if seen[id] {
				continue
			}
			seen[id] = true
			known := image.SizeBytes != nil
			r := cleanup.Resource{ID: id, Cluster: p.region, Category: "nodeResources", ResourceType: "images", Node: node.Metadata.Name, NodeUID: node.Metadata.UID, Runtime: node.Status.NodeInfo.Runtime, Name: strings.Join(names, ", "), Images: names, Owner: node.Metadata.Name, SizeKnown: &known, Source: report.Source, ObservedAt: &now, Observed: true, UsageStatus: "unknown", Protection: "reference_unknown", Decision: "protected"}
			if known {
				r.SizeBytes = *image.SizeBytes
			}
			for _, pod := range pods {
				if pod.Spec.Node != node.Metadata.Name {
					continue
				}
				matched, running := false, false
				for _, container := range append(append(pod.Spec.Containers, pod.Spec.Init...), pod.Spec.Ephemeral...) {
					if aliases[container.Image] || (digest != "" && imageDigest(container.Image) == digest) {
						matched = true
					}
				}
				for _, status := range append(append(pod.Status.Containers, pod.Status.Init...), pod.Status.Ephemeral...) {
					if digest != "" && imageDigest(status.ImageID) == digest {
						matched = true
						running = running || status.State.Running != nil
					}
				}
				if !matched {
					continue
				}
				kind := "desired_workload"
				if running {
					kind = "running_workload"
					r.UsageStatus = "running"
				} else if r.UsageStatus != "running" {
					r.UsageStatus = "referenced"
				}
				if pod.Metadata.Namespace == "rbd-system" || pod.Metadata.Namespace == "kube-system" {
					r.Protection = "system"
				} else if r.Protection != "system" {
					r.Protection = "referenced"
					if r.UsageStatus == "running" {
						r.Protection = "running"
					}
				}
				r.References = append(r.References, cleanup.Reference{Key: pod.Metadata.Namespace + "/" + pod.Metadata.Name, Kind: kind, Name: pod.Metadata.Namespace + "/" + pod.Metadata.Name})
			}
			rows = append(rows, r)
		}
	}
	sort.Slice(rows, func(a, b int) bool { return rows[a].ID < rows[b].ID })
	count := len(rows)
	report.Count = &count
	return rows, report
}
