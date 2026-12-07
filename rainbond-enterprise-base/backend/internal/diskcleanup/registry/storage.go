package registry

import (
	"context"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"
)

// filesystemRevisions enumerates Distribution v2 revision paths, not blob contents.
// The root is an operator-mounted registry v2 directory, never a request path.
func (c *Collector) filesystemRevisions(ctx context.Context) (map[string][]string, map[ManifestKey]time.Time, error) {
	revisions, updated, _, err := c.filesystemInventory(ctx)
	return revisions, updated, err
}

func (c *Collector) filesystemInventory(ctx context.Context) (map[string][]string, map[ManifestKey]time.Time, map[string][]string, error) {
	out := map[string][]string{}
	tags := map[string][]string{}
	updated := map[ManifestKey]time.Time{}
	if c.storageRoot == "" {
		return out, updated, tags, nil
	}
	root, err := os.OpenRoot(c.storageRoot)
	if err != nil {
		return nil, nil, nil, ErrInventory
	}
	defer root.Close()
	visited, count := 0, 0
	err = fs.WalkDir(root.FS(), "repositories", func(path string, entry fs.DirEntry, walkErr error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if walkErr != nil {
			return ErrInventory
		}
		visited++
		if visited > 1000000 || entry.Type()&os.ModeSymlink != 0 {
			return ErrInventory
		}
		if entry.IsDir() {
			tagPath := strings.SplitN(path, "/_manifests/tags/", 2)
			isTagHistory := len(tagPath) == 2 && strings.Count(tagPath[1], "/") == 1 && entry.Name() == "index"
			if entry.Name() == "_layers" || entry.Name() == "_uploads" || isTagHistory {
				return fs.SkipDir
			}
			return nil
		}
		if entry.Name() != "link" {
			return nil
		}
		parts := strings.Split(path, "/")
		n := len(parts)
		if n < 7 || parts[n-5] != "_manifests" {
			return nil
		}
		isRevision := parts[n-4] == "revisions" && parts[n-3] == "sha256"
		isCurrentTag := parts[n-4] == "tags" && parts[n-2] == "current" && tagPattern.MatchString(parts[n-3])
		if !isRevision && !isCurrentTag {
			return nil
		}
		raw, err := root.ReadFile(path)
		digest := string(raw)
		if isRevision && digest == "" {
			digest = "sha256:" + parts[n-2]
		}
		if !digestPattern.MatchString(digest) {
			return ErrInventory
		}
		if err != nil || (isRevision && digest != "sha256:"+parts[n-2]) {
			return ErrInventory
		}
		repo := strings.Join(parts[1:n-5], "/")
		if repo == "" || len(repo) > 255 || !repositoryPattern.MatchString(repo) || strings.Contains(repo, "..") {
			return ErrInventory
		}
		if isCurrentTag {
			tags[repo] = append(tags[repo], parts[n-3])
		}
		hash := strings.TrimPrefix(digest, "sha256:")
		blob := "blobs/sha256/" + hash[:2] + "/" + hash + "/data"
		if _, err := fs.Stat(root.FS(), blob); err != nil {
			if os.IsNotExist(err) {
				// A revision cannot protect or expose content whose manifest blob is
				// already absent. Tagged aliases remain fail-closed in Graph when
				// their Registry lookup cannot resolve to a retained revision.
				return nil
			}
			return ErrInventory
		}
		info, err := entry.Info()
		if err != nil || info.ModTime().IsZero() {
			return ErrInventory
		}
		key := ManifestKey{Repository: repo, Digest: digest}
		if info.ModTime().After(updated[key]) {
			updated[key] = info.ModTime().UTC()
		}
		if !isRevision {
			return nil
		}
		count++
		if count > c.max {
			return ErrInventory
		}
		out[repo] = append(out[repo], digest)
		return nil
	})
	if err != nil {
		return nil, nil, nil, ErrInventory
	}
	for repo := range tags {
		sort.Strings(tags[repo])
	}
	for repo := range out {
		sort.Strings(out[repo])
	}
	return out, updated, tags, nil
}

func (c *Collector) HasStorageInventory() bool { return c.storageRoot != "" }
