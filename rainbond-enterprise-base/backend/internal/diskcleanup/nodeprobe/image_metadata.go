package nodeprobe

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/url"
	"strings"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	runtimeapi "k8s.io/cri-api/pkg/apis/runtime/v1"
)

// This JSON and its fingerprint match Core's NodeImageMetadata contract.
type imageMetadata struct {
	Protocol int      `json:"protocol"`
	ID       string   `json:"id"`
	Tags     []string `json:"tags"`
	Digests  []string `json:"digests"`
	Size     uint64   `json:"size"`
}

func decodeImageMetadata(raw, entry, fingerprint string) (imageMetadata, error) {
	var m imageMetadata
	if raw == "" || len(raw) > 65536 {
		return m, cleanup.ErrInvalid
	}
	d := json.NewDecoder(bytes.NewBufferString(raw))
	d.DisallowUnknownFields()
	if d.Decode(&m) != nil || d.Decode(new(any)) != io.EOF || m.Protocol != 1 || m.ID != "sha256:"+entry {
		return m, cleanup.ErrInvalid
	}
	f, err := criImageFingerprint(&runtimeapi.Image{Id: m.ID, RepoTags: m.Tags, RepoDigests: m.Digests, Size_: m.Size})
	if err != nil || f != fingerprint {
		return imageMetadata{}, cleanup.ErrConflict
	}
	return m, nil
}

func normalizedImageKeys(name string) []string {
	for _, prefix := range []string{"docker-pullable://", "containerd://", "docker://", "cri-o://"} {
		name = strings.TrimPrefix(name, prefix)
	}
	keys := []string{name}
	if at := strings.LastIndex(name, "@"); at >= 0 {
		return append(keys, name[at+1:])
	}
	if criImageID.MatchString(name) {
		return keys
	}
	first, rest, hasSlash := strings.Cut(name, "/")
	if !hasSlash {
		name = "docker.io/library/" + name
	} else if first == "index.docker.io" {
		name = "docker.io/" + rest
	} else if !strings.ContainsAny(first, ".:") && first != "localhost" {
		name = "docker.io/" + name
	}
	if strings.HasPrefix(name, "docker.io/") && strings.Count(name, "/") == 1 {
		name = "docker.io/library/" + strings.TrimPrefix(name, "docker.io/")
	}
	if !strings.Contains(name[strings.LastIndex(name, "/")+1:], ":") {
		name += ":latest"
	}
	return append(keys, name)
}

func imageReferenced(m imageMetadata, refs []string) bool {
	aliases := map[string]bool{}
	for _, name := range append(append([]string{m.ID}, m.Tags...), m.Digests...) {
		for _, key := range normalizedImageKeys(name) {
			aliases[key] = true
		}
	}
	for _, name := range refs {
		for _, key := range normalizedImageKeys(name) {
			if aliases[key] {
				return true
			}
		}
	}
	return false
}

// ImageReferences reads a fresh combined Region/Kubernetes reference inventory.
// Registry readiness is unrelated to the local runtime cache coordination scope.
func (c *NodeCoordinator) ImageReferences(ctx context.Context, source CacheSource) ([]string, error) {
	r := source.Registration
	data, err := c.postBounded(ctx, "/v2/cleanup/stores/"+url.PathEscape(r.StorageID)+"/reference-inventory", map[string]string{"generation": r.Generation}, 8<<20)
	if err != nil {
		return nil, err
	}
	var response struct {
		Bean struct {
			Protocol   int      `json:"protocol"`
			StorageID  string   `json:"storage_id"`
			Generation string   `json:"generation"`
			Complete   bool     `json:"region_records_complete"`
			Images     []string `json:"images"`
		}
	}
	if json.Unmarshal(data, &response) != nil || response.Bean.Protocol != 1 || response.Bean.StorageID != r.StorageID || response.Bean.Generation != r.Generation || !response.Bean.Complete || response.Bean.Images == nil {
		return nil, ErrNodeCoordination
	}
	return response.Bean.Images, nil
}

// NodeImageReferenced compares complete trusted image aliases with source references.
func NodeImageReferenced(r cleanup.Resource, refs []string) bool {
	if !validManagedImage(r) {
		return true
	}
	m, err := decodeImageMetadata(r.ImageMetadata, r.ManagedTarget.Entry, r.ManagedTarget.Fingerprint)
	return err != nil || imageReferenced(m, refs)
}
