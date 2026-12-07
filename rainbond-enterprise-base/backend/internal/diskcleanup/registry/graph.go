package registry

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"reflect"
	"sort"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// ManifestGraph covers every revision, including untagged revisions, of one
// physical registry store. Tagged catalog output alone is not complete coverage.
type ManifestGraph struct {
	StorageID string
	Complete  bool
	Manifests []ManifestNode
}
type ManifestKey struct{ Repository, Digest string }
type ManifestNode struct {
	Repository string
	Digest     string
	Tags       []string
	Children   []string
	Blobs      map[string]uint64
	SizeBytes  uint64
	SizeKnown  bool
}

// GCPlan is an exact, selected-content proposal, not authorization to mutate.
// Blobs excludes content reachable from ANY retained revision in ANY repository.
// LogicalBytes is not physical disk space: storage can deduplicate or compress.
type GCPlan struct {
	StorageID    string
	Revision     string
	Manifests    []ManifestKey
	Blobs        map[string]uint64
	LogicalBytes uint64
	SizeKnown    bool
}

func (g ManifestGraph) PlanRemoval(selected []ManifestKey) (GCPlan, error) {
	result := GCPlan{StorageID: g.StorageID, Blobs: map[string]uint64{}, SizeKnown: true}
	if !g.Complete || g.StorageID == "" || len(selected) == 0 {
		return result, ErrInventory
	}
	nodes := map[ManifestKey]ManifestNode{}
	content := map[string]ManifestNode{}
	sizes := map[string]uint64{}
	known := map[string]bool{}
	canonical := append([]ManifestNode(nil), g.Manifests...)
	for n, node := range canonical {
		if len(node.Repository) > 255 || !repositoryPattern.MatchString(node.Repository) || !digestPattern.MatchString(node.Digest) {
			return result, ErrInventory
		}
		key := ManifestKey{node.Repository, node.Digest}
		if _, exists := nodes[key]; exists {
			return result, ErrInventory
		}
		node.Tags = append([]string(nil), node.Tags...)
		sort.Strings(node.Tags)
		node.Children = append([]string(nil), node.Children...)
		sort.Strings(node.Children)
		for _, child := range node.Children {
			if !digestPattern.MatchString(child) {
				return result, ErrInventory
			}
		}
		for blob, size := range node.Blobs {
			if !digestPattern.MatchString(blob) {
				return result, ErrInventory
			}
			if old, ok := sizes[blob]; ok && known[blob] && old != size {
				return result, ErrInventory
			}
			sizes[blob], known[blob] = size, true
		}
		if node.SizeKnown {
			if old, ok := sizes[node.Digest]; ok && known[node.Digest] && old != node.SizeBytes {
				return result, ErrInventory
			}
			sizes[node.Digest], known[node.Digest] = node.SizeBytes, true
		}
		if old, exists := content[node.Digest]; exists && (!reflect.DeepEqual(old.Children, node.Children) || !reflect.DeepEqual(old.Blobs, node.Blobs) || old.SizeBytes != node.SizeBytes || old.SizeKnown != node.SizeKnown) {
			return result, ErrInventory
		}
		content[node.Digest] = node
		nodes[key] = node
		canonical[n] = node
	}
	sort.Slice(canonical, func(i, j int) bool {
		if canonical[i].Repository == canonical[j].Repository {
			return canonical[i].Digest < canonical[j].Digest
		}
		return canonical[i].Repository < canonical[j].Repository
	})
	raw, _ := json.Marshal(struct {
		Storage string
		Nodes   []ManifestNode
	}{g.StorageID, canonical})
	hash := sha256.Sum256(raw)
	result.Revision = hex.EncodeToString(hash[:])
	// Resolve and validate the entire graph before evaluating selection. Cycles or
	// missing child manifests invalidate the proposal even in unselected images.
	visiting := map[ManifestKey]bool{}
	closures := map[ManifestKey]map[string]bool{}
	var visit func(ManifestKey, int) (map[string]bool, error)
	visit = func(key ManifestKey, depth int) (map[string]bool, error) {
		if depth > 64 || visiting[key] {
			return nil, ErrInventory
		}
		if cached, ok := closures[key]; ok {
			return cached, nil
		}
		node, ok := nodes[key]
		if !ok {
			return nil, ErrInventory
		}
		visiting[key] = true
		all := map[string]bool{node.Digest: true}
		for blob := range node.Blobs {
			all[blob] = true
		}
		for _, child := range node.Children {
			nested, err := visit(ManifestKey{node.Repository, child}, depth+1)
			if err != nil {
				return nil, err
			}
			for blob := range nested {
				all[blob] = true
			}
		}
		visiting[key] = false
		closures[key] = all
		return all, nil
	}
	for key := range nodes {
		if _, err := visit(key, 0); err != nil {
			return result, err
		}
	}
	chosen := map[ManifestKey]bool{}
	for _, key := range selected {
		if _, ok := nodes[key]; !ok || chosen[key] {
			return result, cleanup.ErrConflict
		}
		chosen[key] = true
	}
	retained := map[string]bool{}
	for key, node := range nodes {
		if chosen[key] {
			continue
		}
		// Deleting a repository's child revision would break its retained index,
		// even when the child's bytes survive via another repository.
		for _, child := range node.Children {
			if chosen[ManifestKey{node.Repository, child}] {
				return result, cleanup.ErrConflict
			}
		}
		for blob := range closures[key] {
			retained[blob] = true
		}
	}
	for key := range chosen {
		result.Manifests = append(result.Manifests, key)
		for blob := range closures[key] {
			if !retained[blob] {
				result.Blobs[blob] = sizes[blob]
			}
		}
	}
	sort.Slice(result.Manifests, func(i, j int) bool {
		if result.Manifests[i].Repository == result.Manifests[j].Repository {
			return result.Manifests[i].Digest < result.Manifests[j].Digest
		}
		return result.Manifests[i].Repository < result.Manifests[j].Repository
	})
	for blob, size := range result.Blobs {
		if !known[blob] {
			result.SizeKnown = false
		}
		if ^uint64(0)-result.LogicalBytes < size {
			return GCPlan{}, ErrInventory
		}
		result.LogicalBytes += size
	}
	return result, nil
}
