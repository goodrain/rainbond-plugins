package registry

import (
	"context"
	"io"
	"net/http"
	"os"
	"strings"
)

// The registered read-only mount contains the same immutable manifest bytes
// served by Distribution. Keep catalog/tag discovery, but avoid fetching each
// manifest over HTTP again during inventory and graph verification.
func (c *Collector) manifestContent(ctx context.Context, repo, reference string) ([]byte, http.Header, error) {
	if c.storageRoot == "" {
		return c.get(ctx, c.target("/v2/"+repo+"/manifests/"+reference))
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if len(repo) > 255 || !repositoryPattern.MatchString(repo) {
		return nil, nil, ErrInventory
	}
	root, err := os.OpenRoot(c.storageRoot)
	if err != nil {
		return nil, nil, ErrInventory
	}
	defer root.Close()
	digest := reference
	if !digestPattern.MatchString(digest) {
		if !tagPattern.MatchString(reference) {
			return nil, nil, ErrInventory
		}
		link, err := root.ReadFile("repositories/" + repo + "/_manifests/tags/" + reference + "/current/link")
		if err != nil || !digestPattern.MatchString(string(link)) {
			return nil, nil, ErrInventory
		}
		digest = string(link)
	}
	hash := strings.TrimPrefix(digest, "sha256:")
	link, err := root.ReadFile("repositories/" + repo + "/_manifests/revisions/sha256/" + hash + "/link")
	if err != nil || string(link) != digest {
		return nil, nil, ErrInventory
	}
	file, err := root.Open("blobs/sha256/" + hash[:2] + "/" + hash + "/data")
	if err != nil {
		return nil, nil, ErrInventory
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, nil, ErrInventory
	}
	raw, err := io.ReadAll(io.LimitReader(file, (8<<20)+1))
	if err != nil || len(raw) > 8<<20 {
		return nil, nil, ErrInventory
	}
	// Both callers verify the payload digest exactly as for an HTTP response.
	headers := http.Header{}
	headers.Set("Docker-Content-Digest", digest)
	return raw, headers, nil
}
