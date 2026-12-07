package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"regexp"
	"sort"
	"strings"
)

var tagPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)

// Graph assembles manifest dependencies from all mounted registry revisions.
// It does not claim a concurrency fence: callers must hold registry maintenance
// protection across this read and any later mutation. Catalog-only scans cannot
// authorize GC because untagged revision roots would be invisible.
func (c *Collector) Graph(ctx context.Context) (ManifestGraph, error) {
	graph := ManifestGraph{StorageID: c.base.Scheme + "://" + c.base.Host}
	if c.storageRoot == "" {
		return graph, ErrInventory
	}
	revisions, _, mountedTags, err := c.filesystemInventory(ctx)
	if err != nil {
		return graph, err
	}
	root, err := os.OpenRoot(c.storageRoot)
	if err != nil {
		return graph, ErrInventory
	}
	defer root.Close()
	for repo, digests := range revisions {
		for _, d := range digests {
			raw, err := root.ReadFile("repositories/" + repo + "/_manifests/revisions/sha256/" + strings.TrimPrefix(d, "sha256:") + "/link")
			if err != nil || string(raw) != d {
				return graph, ErrInventory
			}
		}
	}
	for repo, tags := range mountedTags {
		if len(tags) > 0 && len(revisions[repo]) == 0 {
			return graph, ErrInventory
		}
	}
	repos := make([]string, 0, len(revisions))
	for repo := range revisions {
		repos = append(repos, repo)
	}
	sort.Strings(repos)
	for _, repo := range repos {
		if len(repo) > 255 || !repositoryPattern.MatchString(repo) {
			return graph, ErrInventory
		}
		byDigest := map[string]int{}
		for _, d := range revisions[repo] {
			if err := ctx.Err(); err != nil {
				return graph, err
			}
			raw, headers, err := c.manifestContent(ctx, repo, d)
			if err != nil {
				return graph, err
			}
			sum := sha256.Sum256(raw)
			if "sha256:"+hex.EncodeToString(sum[:]) != d {
				return graph, ErrInventory
			}
			if supplied := headers.Get("Docker-Content-Digest"); supplied != "" && supplied != d {
				return graph, ErrInventory
			}
			m, blobs, err := c.manifestBlobs(ctx, repo, raw)
			if err != nil {
				return graph, ErrInventory
			}
			node := ManifestNode{Repository: repo, Digest: d, SizeBytes: uint64(len(raw)), SizeKnown: true, Blobs: blobs}
			if len(m.Manifests) > 0 {
				for _, child := range m.Manifests {
					if !digestPattern.MatchString(child.Digest) || child.Size < 0 {
						return graph, ErrInventory
					}
					node.Children = append(node.Children, child.Digest)
				}
			}
			byDigest[d] = len(graph.Manifests)
			graph.Manifests = append(graph.Manifests, node)
		}
		tags := mountedTags[repo]
		for _, tag := range tags {
			if !tagPattern.MatchString(tag) {
				return graph, ErrInventory
			}
			raw, _, err := c.manifestContent(ctx, repo, tag)
			if err != nil {
				return graph, err
			}
			sum := sha256.Sum256(raw)
			d := "sha256:" + hex.EncodeToString(sum[:])
			index, ok := byDigest[d]
			if !ok {
				return graph, ErrInventory
			}
			graph.Manifests[index].Tags = append(graph.Manifests[index].Tags, tag)
		}
	}
	graph.Complete = true
	return graph, nil
}
