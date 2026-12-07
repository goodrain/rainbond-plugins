// Package registry inventories OCI/Distribution registries and provides a fenced
// manifest deletion adapter. Inventory itself never performs destructive calls.
package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"time"
)

var ErrInventory = errors.New("registry inventory incomplete")
var errRepositoryUnknown = errors.New("registry repository disappeared")
var digestPattern = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
var nextPattern = regexp.MustCompile(`<([^>]+)>;\s*rel="?next"?`)

type Config struct {
	StorageRoot                     string
	AcceptanceReceiptDir            string
	URL, UsernameFile, PasswordFile string
	AllowHTTP                       bool
	MaxManifests                    int
}
type Collector struct {
	storageRoot          string
	acceptanceReceiptDir string
	base                 *url.URL
	client               *http.Client
	username, password   string
	max                  int
}
type descriptor struct {
	Digest string `json:"digest"`
	Size   int64  `json:"size"`
}
type manifest struct {
	SchemaVersion int          `json:"schemaVersion"`
	Config        *descriptor  `json:"config"`
	Layers        []descriptor `json:"layers"`
	Manifests     []descriptor `json:"manifests"`
	FSLayers      []struct {
		BlobSum string `json:"blobSum"`
	} `json:"fsLayers"`
	History []struct {
		V1Compatibility string `json:"v1Compatibility"`
	} `json:"history"`
}

func New(cfg Config) (*Collector, error) {
	if cfg.StorageRoot != "" && (!filepath.IsAbs(cfg.StorageRoot) || filepath.Clean(cfg.StorageRoot) == "/") {
		return nil, cleanup.ErrInvalid
	}
	u, err := url.Parse(cfg.URL)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") || (u.Scheme != "https" && !(cfg.AllowHTTP && u.Scheme == "http")) {
		return nil, cleanup.ErrInvalid
	}
	if cfg.AcceptanceReceiptDir != "" && (!filepath.IsAbs(cfg.AcceptanceReceiptDir) || filepath.Clean(cfg.AcceptanceReceiptDir) == "/") {
		return nil, cleanup.ErrInvalid
	}
	c := &Collector{storageRoot: cfg.StorageRoot, acceptanceReceiptDir: cfg.AcceptanceReceiptDir, base: u, client: &http.Client{Timeout: 20 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, max: cfg.MaxManifests}
	if c.max <= 0 {
		c.max = 10000
	}
	if cfg.UsernameFile != "" || cfg.PasswordFile != "" {
		user, err := os.ReadFile(cfg.UsernameFile)
		if err != nil {
			return nil, err
		}
		pass, err := os.ReadFile(cfg.PasswordFile)
		if err != nil {
			return nil, err
		}
		c.username = strings.TrimSpace(string(user))
		c.password = strings.TrimSpace(string(pass))
		if c.username == "" || c.password == "" {
			return nil, cleanup.ErrInvalid
		}
	}
	return c, nil
}
func (c *Collector) get(ctx context.Context, target *url.URL) ([]byte, http.Header, error) {
	if target.Scheme != c.base.Scheme || target.Host != c.base.Host || target.User != nil {
		return nil, nil, ErrInventory
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, nil, ErrInventory
	}
	req.Header.Set("Accept", "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.v1+prettyjws, application/vnd.docker.distribution.manifest.v1+json")
	if c.username != "" {
		req.SetBasicAuth(c.username, c.password)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, nil, ErrInventory
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		if resp.StatusCode == http.StatusNotFound {
			var envelope struct {
				Errors []struct {
					Code string `json:"code"`
				} `json:"errors"`
			}
			raw, readErr := io.ReadAll(io.LimitReader(resp.Body, (64<<10)+1))
			if readErr == nil && len(raw) <= 64<<10 && json.Unmarshal(raw, &envelope) == nil && len(envelope.Errors) == 1 && envelope.Errors[0].Code == "NAME_UNKNOWN" {
				return nil, nil, errRepositoryUnknown
			}
		}
		return nil, nil, ErrInventory
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (8<<20)+1))
	if err != nil || len(raw) > 8<<20 {
		return nil, nil, ErrInventory
	}
	return raw, resp.Header, nil
}

func (c *Collector) blobSize(ctx context.Context, repo, digest string) (uint64, error) {
	if !digestPattern.MatchString(digest) {
		return 0, ErrInventory
	}
	if c.storageRoot != "" {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		root, err := os.OpenRoot(c.storageRoot)
		if err != nil {
			return 0, ErrInventory
		}
		defer root.Close()
		hash := strings.TrimPrefix(digest, "sha256:")
		info, err := root.Stat("blobs/sha256/" + hash[:2] + "/" + hash + "/data")
		if err != nil || !info.Mode().IsRegular() || info.Size() < 0 {
			return 0, ErrInventory
		}
		return uint64(info.Size()), nil
	}
	target := c.target("/v2/" + repo + "/blobs/" + digest)
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, target.String(), nil)
	if err != nil {
		return 0, ErrInventory
	}
	if c.username != "" {
		req.SetBasicAuth(c.username, c.password)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return 0, ErrInventory
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength < 0 {
		return 0, ErrInventory
	}
	return uint64(resp.ContentLength), nil
}

func (c *Collector) manifestBlobs(ctx context.Context, repo string, raw []byte) (manifest, map[string]uint64, error) {
	var m manifest
	if json.Unmarshal(raw, &m) != nil {
		return manifest{}, nil, ErrInventory
	}
	blobs := map[string]uint64{}
	add := func(d descriptor) error {
		if !digestPattern.MatchString(d.Digest) || d.Size < 0 {
			return ErrInventory
		}
		if old, ok := blobs[d.Digest]; ok && old != uint64(d.Size) {
			return ErrInventory
		}
		blobs[d.Digest] = uint64(d.Size)
		return nil
	}
	switch m.SchemaVersion {
	case 1:
		if len(m.FSLayers) == 0 || len(m.History) != len(m.FSLayers) || m.Config != nil || len(m.Layers) > 0 || len(m.Manifests) > 0 {
			return manifest{}, nil, ErrInventory
		}
		for _, history := range m.History {
			var value map[string]interface{}
			if history.V1Compatibility == "" || json.Unmarshal([]byte(history.V1Compatibility), &value) != nil || value == nil {
				return manifest{}, nil, ErrInventory
			}
		}
		for _, layer := range m.FSLayers {
			if !digestPattern.MatchString(layer.BlobSum) {
				return manifest{}, nil, ErrInventory
			}
			if _, exists := blobs[layer.BlobSum]; exists {
				continue
			}
			size, err := c.blobSize(ctx, repo, layer.BlobSum)
			if err != nil {
				return manifest{}, nil, err
			}
			blobs[layer.BlobSum] = size
		}
	case 2:
		if len(m.Manifests) > 0 {
			if m.Config != nil || len(m.Layers) > 0 {
				return manifest{}, nil, ErrInventory
			}
			return m, blobs, nil
		}
		if m.Config == nil || add(*m.Config) != nil {
			return manifest{}, nil, ErrInventory
		}
		for _, layer := range m.Layers {
			if err := add(layer); err != nil {
				return manifest{}, nil, err
			}
		}
	default:
		return manifest{}, nil, ErrInventory
	}
	return m, blobs, nil
}
func (c *Collector) target(path string) *url.URL {
	u := *c.base
	u.Path = path
	u.RawQuery = ""
	return &u
}
func (c *Collector) list(ctx context.Context, path, field string) ([]string, error) {
	target := c.target(path)
	target.RawQuery = "n=100"
	seen := map[string]bool{}
	unique := map[string]bool{}
	result := []string{}
	for page := 0; target != nil && page < 1000; page++ {
		if seen[target.String()] {
			return nil, ErrInventory
		}
		seen[target.String()] = true
		raw, headers, err := c.get(ctx, target)
		if err != nil {
			if field == "tags" && errors.Is(err, errRepositoryUnknown) {
				return []string{}, nil
			}
			return nil, err
		}
		var data map[string]json.RawMessage
		if json.Unmarshal(raw, &data) != nil {
			return nil, ErrInventory
		}
		value, exists := data[field]
		if !exists {
			return nil, ErrInventory
		}
		var entries []string
		if json.Unmarshal(value, &entries) != nil {
			return nil, ErrInventory
		}
		for _, entry := range entries {
			if entry == "" || strings.ContainsAny(entry, "?\\#") || strings.Contains(entry, "..") || strings.HasPrefix(entry, "/") {
				return nil, ErrInventory
			}
			if !unique[entry] {
				result = append(result, entry)
				unique[entry] = true
			}
			if len(result) > c.max {
				return nil, ErrInventory
			}
		}
		match := nextPattern.FindStringSubmatch(headers.Get("Link"))
		if len(match) == 0 && headers.Get("Link") != "" {
			return nil, ErrInventory
		}
		if len(match) == 0 {
			sort.Strings(result)
			return result, nil
		}
		next, err := url.Parse(match[1])
		if err != nil {
			return nil, ErrInventory
		}
		next = target.ResolveReference(next)
		if next.Path != path || next.Host != c.base.Host || next.Scheme != c.base.Scheme || next.User != nil {
			return nil, ErrInventory
		}
		target = next
	}
	return nil, ErrInventory
}
func (c *Collector) readManifest(ctx context.Context, repo, reference string, cache map[string]map[string]uint64, depth int) (string, map[string]uint64, error) {
	if depth > 8 || len(cache) >= c.max {
		return "", nil, ErrInventory
	}
	cacheKey := repo + "@" + reference
	if cached, ok := cache[cacheKey]; ok {
		return reference, cached, nil
	}
	raw, headers, err := c.manifestContent(ctx, repo, reference)
	if err != nil {
		return "", nil, err
	}
	sum := sha256.Sum256(raw)
	digest := "sha256:" + hex.EncodeToString(sum[:])
	if supplied := headers.Get("Docker-Content-Digest"); supplied != "" && supplied != digest {
		return "", nil, ErrInventory
	}
	if strings.HasPrefix(reference, "sha256:") && reference != digest {
		return "", nil, ErrInventory
	}
	m, blobs, err := c.manifestBlobs(ctx, repo, raw)
	if err != nil {
		return "", nil, err
	}
	if len(m.Manifests) > 0 {
		for _, child := range m.Manifests {
			if !digestPattern.MatchString(child.Digest) {
				return "", nil, ErrInventory
			}
			_, nested, err := c.readManifest(ctx, repo, child.Digest, cache, depth+1)
			if err != nil {
				return "", nil, err
			}
			for key, size := range nested {
				if prior, ok := blobs[key]; ok && prior != size {
					return "", nil, ErrInventory
				}
				blobs[key] = size
			}
		}
	}
	cache[repo+"@"+digest] = blobs
	return digest, blobs, nil
}
func (c *Collector) Inventory(ctx context.Context, cluster string) ([]cleanup.Resource, error) {
	revisions, updatedAt, mountedTags, err := c.filesystemInventory(ctx)
	if err != nil {
		return nil, err
	}
	repos := []string{}
	if c.storageRoot == "" {
		repos, err = c.list(ctx, "/v2/_catalog", "repositories")
		if err != nil {
			return nil, err
		}
	} else {
		seenRepos := map[string]bool{}
		for repo := range revisions {
			seenRepos[repo] = true
		}
		for repo := range mountedTags {
			seenRepos[repo] = true
		}
		for repo := range seenRepos {
			repos = append(repos, repo)
		}
	}
	sort.Strings(repos)
	rows := []cleanup.Resource{}
	cache := map[string]map[string]uint64{}
	seen := map[string]int{}
	for _, repo := range repos {
		tags := mountedTags[repo]
		if c.storageRoot == "" {
			tags, err = c.list(ctx, "/v2/"+repo+"/tags/list", "tags")
			if err != nil {
				return nil, err
			}
		}
		type reference struct {
			name string
			tag  bool
		}
		references := []reference{}
		for _, tag := range tags {
			references = append(references, reference{tag, true})
		}
		for _, digest := range revisions[repo] {
			references = append(references, reference{digest, false})
		}
		for _, ref := range references {
			tag := ref.name
			if strings.Contains(tag, "/") {
				return nil, ErrInventory
			}
			digest, blobs, err := c.readManifest(ctx, repo, tag, cache, 0)
			if err != nil {
				return nil, err
			}
			identity := c.base.Host + "/" + repo + "@" + digest
			locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: c.base.Scheme + "://" + c.base.Host, Repository: repo, Digest: digest}
			resourceID, err := locator.ResourceID(cluster)
			if err != nil {
				return nil, ErrInventory
			}
			if index, exists := seen[resourceID]; exists {
				if ref.tag {
					rows[index].Tags = append(rows[index].Tags, tag)
				}
				continue
			}
			seen[resourceID] = len(rows)
			if len(seen) > c.max {
				return nil, ErrInventory
			}
			var size uint64
			for _, bytes := range blobs {
				if ^uint64(0)-size < bytes {
					return nil, ErrInventory
				}
				size += bytes
			}
			artifactID, err := locator.ArtifactID()
			if err != nil {
				return nil, ErrInventory
			}
			aliases := []string{}
			if ref.tag {
				aliases = append(aliases, tag)
			}
			rows = append(rows, cleanup.Resource{ID: resourceID, ArtifactID: artifactID, Locator: &locator, Tags: aliases, Cluster: cluster, Category: "registry_unreferenced", ResourceType: "images", Name: fmt.Sprintf("%s:%s", repo, tag), Owner: identity, SizeBytes: size, Observed: true, Protection: "reference_unknown", Decision: "protected", Reason: "reference_unknown", Actions: []cleanup.Reference{}})
		}
	}
	for i := range rows {
		sort.Strings(rows[i].Tags)
		rows[i].Name = rows[i].Locator.Repository + "@" + rows[i].Locator.Digest
		if len(rows[i].Tags) > 0 {
			rows[i].Name = rows[i].Locator.Repository + ":" + strings.Join(rows[i].Tags, ", ")
		}
		rows[i].Images = []string{c.base.Host + "/" + rows[i].Locator.Repository + "@" + rows[i].Locator.Digest}
		for _, tag := range rows[i].Tags {
			rows[i].Images = append(rows[i].Images, c.base.Host+"/"+rows[i].Locator.Repository+":"+tag)
		}
	}
	acceptanceTimes := acceptanceReceiptTimes(c.acceptanceReceiptDir, c.base.String(), time.Now().UTC())
	for i := range rows {
		if rows[i].Locator == nil {
			continue
		}
		key := ManifestKey{Repository: rows[i].Locator.Repository, Digest: rows[i].Locator.Digest}
		updated := updatedAt[key]
		if created, ok := acceptanceTimes[key.Repository+"@"+key.Digest]; ok && created.After(updated) {
			updated = created
		}
		if !updated.IsZero() {
			rows[i].UnusedSince = &updated
		}
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
	return rows, nil
}
