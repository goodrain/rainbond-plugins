package registry

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var errAcceptance = errors.New("registry acceptance fixture incomplete; do not replay writes")
var acceptanceUploadID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
var acceptanceRunID = regexp.MustCompile(`^[a-f0-9]{32}$`)

// AcceptanceImage identifies new test-only content, not a cleanup permission.
type AcceptanceImage struct {
	Repository   string   `json:"repository"`
	Digest       string   `json:"digest"`
	ConfigDigest string   `json:"configDigest"`
	Layers       []string `json:"layers"`
}

// AcceptanceReceipt is written before publishing any owned test content.
// Neither credentials nor upload tokens are stored in it.
type AcceptanceReceipt struct {
	Protocol  int               `json:"protocol"`
	RunID     string            `json:"runID"`
	Registry  string            `json:"registry"`
	CreatedAt time.Time         `json:"createdAt"`
	Images    []AcceptanceImage `json:"images"`
}
type acceptanceBlob struct {
	data           []byte
	digest, diffID string
}

// acceptanceReceiptTimes returns creation evidence only for complete receipts
// stored on the plugin's durable state volume. Ordinary Registry resources do
// not receive a timestamp from filesystem metadata.
func acceptanceReceiptTimes(dir, registryURL string, now time.Time) map[string]time.Time {
	result := map[string]time.Time{}
	if dir == "" || registryURL == "" || now.IsZero() {
		return result
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) > 256 {
		return result
	}
	ambiguous := map[string]bool{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 || !strings.HasPrefix(name, "registry-acceptance-") || !strings.HasSuffix(name, ".json") {
			continue
		}
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > 64<<10 {
			continue
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		completePath := path + ".complete"
		completeInfo, err := os.Lstat(completePath)
		if err != nil || !completeInfo.Mode().IsRegular() || completeInfo.Size() <= 0 || completeInfo.Size() > 256 {
			continue
		}
		complete, err := os.ReadFile(completePath)
		if err != nil || strings.TrimSpace(string(complete)) != acceptanceDigest(raw) {
			continue
		}
		var receipt AcceptanceReceipt
		if json.Unmarshal(raw, &receipt) != nil || receipt.Protocol != 1 || !acceptanceRunID.MatchString(receipt.RunID) || receipt.Registry != registryURL || receipt.CreatedAt.IsZero() || receipt.CreatedAt.After(now) || len(receipt.Images) != 2 {
			continue
		}
		want := map[string]bool{"selected": true, "retained": true}
		bound := map[string]time.Time{}
		valid := true
		for _, image := range receipt.Images {
			prefix := "rainbond-disk-acceptance/" + receipt.RunID + "/"
			kind := strings.TrimPrefix(image.Repository, prefix)
			if !want[kind] || image.Repository != prefix+kind || !digestPattern.MatchString(image.Digest) {
				valid = false
				break
			}
			delete(want, kind)
			bound[image.Repository+"@"+image.Digest] = receipt.CreatedAt
		}
		if !valid || len(want) != 0 || len(bound) != 2 {
			continue
		}
		for key, created := range bound {
			if prior, exists := result[key]; exists && !prior.Equal(created) {
				ambiguous[key] = true
				delete(result, key)
				continue
			}
			if !ambiguous[key] {
				result[key] = created
			}
		}
	}
	return result
}

func acceptanceDigest(data []byte) string {
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:])
}
func acceptanceLayer(name string, size int) (acceptanceBlob, error) {
	data := make([]byte, size)
	if _, err := rand.Read(data); err != nil {
		return acceptanceBlob{}, err
	}
	var raw bytes.Buffer
	writer := tar.NewWriter(&raw)
	if err := writer.WriteHeader(&tar.Header{Name: "acceptance/" + name, Mode: 0600, Size: int64(size)}); err != nil {
		return acceptanceBlob{}, err
	}
	if _, err := writer.Write(data); err != nil {
		return acceptanceBlob{}, err
	}
	if err := writer.Close(); err != nil {
		return acceptanceBlob{}, err
	}
	var compressed bytes.Buffer
	gz := gzip.NewWriter(&compressed)
	if _, err := gz.Write(raw.Bytes()); err != nil {
		return acceptanceBlob{}, err
	}
	if err := gz.Close(); err != nil {
		return acceptanceBlob{}, err
	}
	return acceptanceBlob{data: compressed.Bytes(), digest: acceptanceDigest(compressed.Bytes()), diffID: acceptanceDigest(raw.Bytes())}, nil
}
func writeAcceptanceFile(name string, data []byte) error {
	file, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err := file.Write(data); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	dir, err := os.Open(filepath.Dir(name))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
func (c *Collector) acceptanceRequest(ctx context.Context, method string, target *url.URL, body []byte, contentType string, want int) (http.Header, error) {
	if target.Scheme != c.base.Scheme || target.Host != c.base.Host || target.User != nil || target.Fragment != "" {
		return nil, errAcceptance
	}
	request, err := http.NewRequestWithContext(ctx, method, target.String(), bytes.NewReader(body))
	if err != nil {
		return nil, errAcceptance
	}
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	if c.username != "" {
		request.SetBasicAuth(c.username, c.password)
	}
	response, err := c.client.Do(request)
	if err != nil {
		return nil, errAcceptance
	}
	defer response.Body.Close()
	io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	if response.StatusCode != want {
		return nil, errAcceptance
	}
	return response.Header, nil
}
func (c *Collector) publishAcceptanceBlob(ctx context.Context, repo string, blob acceptanceBlob) error {
	prefix := "/v2/" + repo + "/blobs/uploads/"
	header, err := c.acceptanceRequest(ctx, http.MethodPost, c.target(prefix), nil, "", 202)
	if err != nil {
		return err
	}
	location, err := url.Parse(header.Get("Location"))
	if err != nil || header.Get("Location") == "" {
		return errAcceptance
	}
	location = c.base.ResolveReference(location)
	if !strings.HasPrefix(location.Path, prefix) || !acceptanceUploadID.MatchString(strings.TrimPrefix(location.Path, prefix)) {
		return errAcceptance
	}
	query := location.Query()
	query.Set("digest", blob.digest)
	location.RawQuery = query.Encode()
	header, err = c.acceptanceRequest(ctx, http.MethodPut, location, blob.data, "application/octet-stream", 201)
	if err != nil || header.Get("Docker-Content-Digest") != blob.digest {
		return errAcceptance
	}
	return nil
}

// CreateAcceptanceFixture publishes A/B images with shared and exclusive layers.
// It only creates cryptographically unique rainbond-disk-acceptance repositories.
// Receipt reuse, errors and uncertain responses never trigger retries or deletes.
func (c *Collector) CreateAcceptanceFixture(ctx context.Context, receiptPath string) (AcceptanceReceipt, error) {
	denied := AcceptanceReceipt{}
	if ctx.Err() != nil {
		return denied, ctx.Err()
	}
	if !filepath.IsAbs(receiptPath) || filepath.Clean(receiptPath) != receiptPath {
		return denied, errAcceptance
	}
	for _, name := range []string{receiptPath, receiptPath + ".complete"} {
		if _, err := os.Lstat(name); !os.IsNotExist(err) {
			return denied, errAcceptance
		}
	}
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return denied, err
	}
	receipt := AcceptanceReceipt{Protocol: 1, RunID: hex.EncodeToString(id[:]), Registry: c.base.String(), CreatedAt: time.Now().UTC()}
	shared, err := acceptanceLayer("shared.bin", 1<<20)
	if err != nil {
		return denied, err
	}
	selected, err := acceptanceLayer("selected.bin", 8<<20)
	if err != nil {
		return denied, err
	}
	retained, err := acceptanceLayer("retained.bin", 1<<20)
	if err != nil {
		return denied, err
	}
	extras := []acceptanceBlob{selected, retained}
	names := []string{"selected", "retained"}
	bodies := [][]byte{}
	configs := []acceptanceBlob{}
	for i, name := range names {
		config, err := json.Marshal(map[string]interface{}{"architecture": "amd64", "os": "linux", "rootfs": map[string]interface{}{"type": "layers", "diff_ids": []string{shared.diffID, extras[i].diffID}}, "config": map[string]interface{}{"Labels": map[string]string{"rainbond.disk.acceptance": receipt.RunID}}})
		if err != nil {
			return denied, err
		}
		cfg := acceptanceBlob{data: config, digest: acceptanceDigest(config)}
		configs = append(configs, cfg)
		descriptor := func(blob acceptanceBlob, media string) map[string]interface{} {
			return map[string]interface{}{"mediaType": media, "digest": blob.digest, "size": len(blob.data)}
		}
		body, err := json.Marshal(map[string]interface{}{"schemaVersion": 2, "mediaType": "application/vnd.docker.distribution.manifest.v2+json", "config": descriptor(cfg, "application/vnd.docker.container.image.v1+json"), "layers": []map[string]interface{}{descriptor(shared, "application/vnd.docker.image.rootfs.diff.tar.gzip"), descriptor(extras[i], "application/vnd.docker.image.rootfs.diff.tar.gzip")}})
		if err != nil {
			return denied, err
		}
		receipt.Images = append(receipt.Images, AcceptanceImage{Repository: "rainbond-disk-acceptance/" + receipt.RunID + "/" + name, Digest: acceptanceDigest(body), ConfigDigest: cfg.digest, Layers: []string{shared.digest, extras[i].digest}})
		bodies = append(bodies, body)
	}
	raw, err := json.MarshalIndent(receipt, "", "  ")
	if err != nil {
		return denied, err
	}
	if err := writeAcceptanceFile(receiptPath, raw); err != nil {
		return denied, err
	}
	for i, image := range receipt.Images {
		for _, blob := range []acceptanceBlob{shared, extras[i], configs[i]} {
			if err := c.publishAcceptanceBlob(ctx, image.Repository, blob); err != nil {
				return receipt, err
			}
		}
		header, err := c.acceptanceRequest(ctx, http.MethodPut, c.target("/v2/"+image.Repository+"/manifests/fixture"), bodies[i], "application/vnd.docker.distribution.manifest.v2+json", 201)
		if err != nil || header.Get("Docker-Content-Digest") != image.Digest {
			return receipt, errAcceptance
		}
	}
	for _, image := range receipt.Images {
		actual, _, err := c.get(ctx, c.target("/v2/"+image.Repository+"/manifests/"+image.Digest))
		if err != nil || acceptanceDigest(actual) != image.Digest {
			return receipt, errAcceptance
		}
	}
	if err := writeAcceptanceFile(receiptPath+".complete", []byte(acceptanceDigest(raw)+"\n")); err != nil {
		return receipt, err
	}
	return receipt, nil
}
