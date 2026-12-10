// Package nodeprobe collects runtime inventory and metadata below configured cache roots.
// Collection never reads file contents or invokes runtime mutations. Managed
// entry deletion requires a separate trusted writer/reference admission.
package nodeprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

type Root struct {
	Kind      string `json:"kind"`
	StorageID string `json:"storageId"`
	Path      string `json:"path"`
}
type Config struct {
	ScanID          string `json:"scanId,omitempty"`
	Region          string `json:"region"`
	Node            string `json:"node"`
	NodeUID         string `json:"nodeUid"`
	RuntimeEndpoint string `json:"runtimeEndpoint"`
	Roots           []Root `json:"roots"`
}
type Report struct {
	ScanID     string                 `json:"scanId,omitempty"`
	Version    int                    `json:"version"`
	Region     string                 `json:"region"`
	Node       string                 `json:"node"`
	NodeUID    string                 `json:"nodeUid"`
	ObservedAt time.Time              `json:"observedAt"`
	Resources  []cleanup.Resource     `json:"resources"`
	Sources    []cleanup.SourceReport `json:"sources"`
}
type Command func(context.Context, ...string) ([]byte, error)

var rootSources = map[string]string{"cache": "node_build_cache", "dependencies": "node_dependency_cache", "logs": "node_archived_logs", "upload_events": "node_upload_events", "upload_components": "node_upload_components"}

func resourceID(scope, kind, name string) string {
	s := sha256.Sum256([]byte(scope + "\x00" + kind + "\x00" + name))
	return hex.EncodeToString(s[:])
}
func runtimeID(value string) string {
	for _, prefix := range []string{"containerd://", "docker://", "cri-o://"} {
		value = strings.TrimPrefix(value, prefix)
	}
	return value
}

func Collect(ctx context.Context, config Config, run Command) (Report, error) {
	if config.Region == "" || config.Node == "" || config.NodeUID == "" || len(config.Roots) > 100 {
		return Report{}, cleanup.ErrInvalid
	}
	for _, root := range config.Roots {
		if rootSources[root.Kind] == "" || root.StorageID == "" || !filepath.IsAbs(root.Path) || filepath.Clean(root.Path) == "/" {
			return Report{}, cleanup.ErrInvalid
		}
	}
	report := Report{ScanID: config.ScanID, Version: 1, Region: config.Region, Node: config.Node, NodeUID: config.NodeUID, ObservedAt: time.Now().UTC(), Resources: []cleanup.Resource{}, Sources: []cleanup.SourceReport{}}
	runtimeSource := cleanup.SourceReport{Source: "cri_images", Category: "nodeResources", Status: "not_configured", Reason: "runtime_reader_required", ObservedAt: report.ObservedAt}
	if config.RuntimeEndpoint != "" {
		u, err := url.Parse(config.RuntimeEndpoint)
		if err != nil || u.Scheme != "unix" || u.Host != "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !filepath.IsAbs(u.Path) || run == nil {
			return Report{}, cleanup.ErrInvalid
		}
		rows, status := readRuntime(ctx, config, run, report.ObservedAt)
		report.Resources = append(report.Resources, rows...)
		runtimeSource.Status = status
		runtimeSource.Reason = ""
		if status == "unavailable" {
			runtimeSource.Reason = "runtime_read_failed"
		} else {
			count := len(rows)
			runtimeSource.Count = &count
			if status == "partial" {
				runtimeSource.Reason = "runtime_usage_incomplete"
			}
		}
	}
	report.Sources = append(report.Sources, runtimeSource)
	for _, kind := range []string{"cache", "dependencies", "logs"} {
		source := cleanup.SourceReport{Source: rootSources[kind], Category: "nodeResources", Status: "not_configured", Reason: "managed_root_required", ObservedAt: report.ObservedAt}
		count := 0
		listed := false
		for _, root := range config.Roots {
			if root.Kind != kind {
				continue
			}
			if source.Status == "not_configured" {
				source.Status = "ready"
				source.Reason = ""
			}
			info, err := os.Lstat(root.Path)
			if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
				source.Status = "partial"
				source.Reason = "managed_root_unavailable"
				continue
			}
			handle, err := os.OpenRoot(root.Path)
			if err != nil {
				source.Status = "partial"
				source.Reason = "managed_root_unavailable"
				continue
			}
			defer handle.Close()
			anchored, err := handle.Stat(".")
			if err != nil || !os.SameFile(info, anchored) {
				source.Status = "partial"
				source.Reason = "managed_root_unavailable"
				continue
			}
			entries, err := fs.ReadDir(handle.FS(), ".")
			if err != nil || len(entries) > 10000 {
				source.Status = "partial"
				source.Reason = "managed_root_unavailable"
				continue
			}
			listed = true
			for _, entry := range entries {
				if ctx.Err() != nil {
					return Report{}, ctx.Err()
				}
				if entry.Type()&os.ModeSymlink != 0 {
					source.Status = "partial"
					source.Reason = "symlinks_skipped"
					continue
				}
				beforeFingerprint, beforeErr := managedFingerprint(ctx, handle, entry.Name())
				size, complete, modified := measure(ctx, handle.FS(), entry.Name())
				if !complete {
					source.Status = "partial"
					source.Reason = "managed_root_partial"
				}
				var target *cleanup.ManagedTarget
				if complete {
					fingerprint, targetErr := managedFingerprint(ctx, handle, entry.Name())
					if targetErr == nil && beforeErr == nil && fingerprint == beforeFingerprint {
						target = &cleanup.ManagedTarget{NodeUID: config.NodeUID, StorageID: root.StorageID, Entry: entry.Name(), Fingerprint: fingerprint}
					}
				}
				report.Resources = append(report.Resources, cleanup.Resource{ManagedTarget: target, ID: resourceID(config.Region+"/"+root.StorageID, kind, entry.Name()), Cluster: config.Region, Category: "nodeResources", ResourceType: kind, Node: config.Node, NodeUID: config.NodeUID, Name: entry.Name(), Path: filepath.Join(root.Path, entry.Name()), Owner: root.StorageID, Source: source.Source, SizeBytes: size, SizeKnown: &complete, LastModified: modified, ObservedAt: &report.ObservedAt, Observed: true, UsageStatus: "unknown", Protection: "reference_unknown", Decision: "protected"})
				count++
			}
		}
		if listed {
			source.Count = &count
		} else if source.Status != "not_configured" {
			source.Status = "unavailable"
		}
		report.Sources = append(report.Sources, source)
	}
	for _, root := range config.Roots {
		if root.Kind == "upload_events" || root.Kind == "upload_components" {
			rows, source := collectPackages(ctx, config, root, report.ObservedAt)
			report.Resources = append(report.Resources, rows...)
			report.Sources = append(report.Sources, source)
		}
	}
	sort.Slice(report.Resources, func(i, j int) bool { return report.Resources[i].ID < report.Resources[j].ID })
	return report, nil
}

func measure(ctx context.Context, filesystem fs.FS, path string) (uint64, bool, *time.Time) {
	var size uint64
	complete := true
	files := 0
	var modified *time.Time
	err := fs.WalkDir(filesystem, path, func(_ string, entry fs.DirEntry, walkErr error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if walkErr != nil {
			complete = false
			return fs.SkipDir
		}
		files++
		if files > 100000 {
			return errors.New("inventory limit")
		}
		if entry.Type()&os.ModeSymlink != 0 {
			complete = false
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			complete = false
			return nil
		}
		at := info.ModTime().UTC()
		if modified == nil || at.After(*modified) {
			modified = &at
		}
		if info.Mode().IsRegular() {
			if info.Size() < 0 || ^uint64(0)-size < uint64(info.Size()) {
				return errors.New("invalid size")
			}
			size += uint64(info.Size())
		} else if !info.IsDir() {
			complete = false
		}
		return nil
	})
	return size, complete && err == nil, modified
}

func readRuntime(ctx context.Context, c Config, run Command, at time.Time) ([]cleanup.Resource, string) {
	args := []string{"--runtime-endpoint", c.RuntimeEndpoint, "--image-endpoint", c.RuntimeEndpoint}
	raw, err := run(ctx, append(args, "images", "--output=json")...)
	var images struct {
		Images []struct {
			ID          string          `json:"id"`
			RepoTags    []string        `json:"repoTags"`
			RepoDigests []string        `json:"repoDigests"`
			Size        json.RawMessage `json:"size"`
			Pinned      bool            `json:"pinned"`
		} `json:"images"`
	}
	if err != nil || len(raw) > 32<<20 || json.Unmarshal(raw, &images) != nil || images.Images == nil || len(images.Images) > 20000 {
		return nil, "unavailable"
	}
	raw, err = run(ctx, append(args, "ps", "--all", "--output=json")...)
	var containers struct {
		Containers []struct {
			ImageRef string          `json:"imageRef"`
			State    json.RawMessage `json:"state"`
			Metadata struct {
				Name string `json:"name"`
			} `json:"metadata"`
			Labels struct {
				Namespace string `json:"io.kubernetes.pod.namespace"`
				Pod       string `json:"io.kubernetes.pod.name"`
			} `json:"labels"`
		} `json:"containers"`
	}
	status := "ready"
	if err != nil || len(raw) > 32<<20 || json.Unmarshal(raw, &containers) != nil || containers.Containers == nil {
		status = "partial"
	}
	if len(containers.Containers) > 100000 {
		return nil, "unavailable"
	}
	byImage := map[string][]int{}
	for n, container := range containers.Containers {
		key := runtimeID(container.ImageRef)
		byImage[key] = append(byImage[key], n)
	}
	rows := []cleanup.Resource{}
	for _, image := range images.Images {
		if ctx.Err() != nil {
			return nil, "unavailable"
		}
		if image.ID == "" {
			return nil, "unavailable"
		}
		size, sizeErr := strconv.ParseUint(strings.Trim(string(image.Size), "\""), 10, 64)
		known := sizeErr == nil
		names := append(append([]string{}, image.RepoTags...), image.RepoDigests...)
		sort.Strings(names)
		name := strings.Join(names, ", ")
		if name == "" {
			name = image.ID
		}
		r := cleanup.Resource{ID: resourceID(c.Region+"/"+c.NodeUID, "cri_image", image.ID), Cluster: c.Region, Category: "nodeResources", ResourceType: "images", Node: c.Node, NodeUID: c.NodeUID, Name: name, Owner: c.Node, Images: names, Runtime: c.RuntimeEndpoint, Source: "cri_images", SizeBytes: size, SizeKnown: &known, ObservedAt: &at, Observed: true, UsageStatus: "unknown", Protection: "reference_unknown", Decision: "protected"}
		native := &runtimeapi.Image{Id: image.ID, RepoTags: image.RepoTags, RepoDigests: image.RepoDigests, Size_: size}
		if target, err := InspectCRIImageTarget(c.NodeUID, c.RuntimeEndpoint, native); err == nil && known {
			storage := ""
			for _, root := range c.Roots {
				if root.Kind == "cache" {
					if storage != "" {
						storage = ""
						break
					}
					storage = root.StorageID
				}
			}
			if storage != "" {
				m := imageMetadata{Protocol: 1, ID: image.ID, Tags: append([]string(nil), image.RepoTags...), Digests: append([]string(nil), image.RepoDigests...), Size: size}
				sort.Strings(m.Tags)
				sort.Strings(m.Digests)
				encoded, _ := json.Marshal(m)
				r.ManagedTarget = &cleanup.ManagedTarget{Kind: "images", NodeUID: c.NodeUID, StorageID: storage, Entry: strings.TrimPrefix(image.ID, "sha256:"), Fingerprint: target.Fingerprint}
				r.ImageMetadata = string(encoded)
				r.Owner = storage
			}
		}
		if image.Pinned {
			r.Protection = "system"
			r.UsageStatus = "pinned"
		}
		for _, n := range byImage[runtimeID(image.ID)] {
			container := containers.Containers[n]
			running := string(container.State) == `"CONTAINER_RUNNING"` || string(container.State) == "1"
			if running {
				r.UsageStatus = "running"
			} else if r.UsageStatus != "running" {
				r.UsageStatus = "referenced"
			}
			if container.Labels.Namespace == "rbd-system" || container.Labels.Namespace == "kube-system" {
				r.Protection = "system"
			} else if r.Protection != "system" {
				r.Protection = "referenced"
			}
			r.References = append(r.References, cleanup.Reference{Key: container.Labels.Namespace + "/" + container.Labels.Pod + "/" + container.Metadata.Name, Kind: "runtime_container", Name: container.Labels.Namespace + "/" + container.Labels.Pod + "/" + container.Metadata.Name})
		}
		rows = append(rows, r)
	}
	return rows, status
}
