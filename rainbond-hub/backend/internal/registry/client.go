package registry

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
	"github.com/google/go-containerregistry/pkg/authn"
	"github.com/google/go-containerregistry/pkg/crane"
	"github.com/google/go-containerregistry/pkg/name"
	v1 "github.com/google/go-containerregistry/pkg/v1"
	"github.com/google/go-containerregistry/pkg/v1/tarball"
	"github.com/sirupsen/logrus"
)

const (
	defaultTimeout = 15 * time.Second
)

var manifestAcceptTypes = []string{
	"application/vnd.docker.distribution.manifest.v2+json",
	"application/vnd.docker.distribution.manifest.list.v2+json",
	"application/vnd.oci.image.manifest.v1+json",
	"application/vnd.oci.image.index.v1+json",
}

type Config struct {
	Logger *logrus.Logger
}

type Client struct {
	httpClient *http.Client
	logger     *logrus.Logger
}

func NewClient(cfg Config) *Client {
	logger := cfg.Logger
	if logger == nil {
		logger = logrus.New()
	}

	return &Client{
		httpClient: &http.Client{Timeout: defaultTimeout},
		logger:     logger,
	}
}

func (c *Client) Ping(ctx context.Context, cfg model.ImageHubConfig) error {
	req, err := c.newRequest(ctx, http.MethodGet, cfg, "/v2/", nil)
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("registry ping failed: %s", resp.Status)
	}
	return nil
}

func (c *Client) ListRepositories(ctx context.Context, cfg model.ImageHubConfig) ([]string, error) {
	req, err := c.newRequest(ctx, http.MethodGet, cfg, "/v2/_catalog?n=1000", nil)
	if err != nil {
		return nil, err
	}

	var payload struct {
		Repositories []string `json:"repositories"`
	}
	if err := c.doJSON(req, &payload); err != nil {
		return nil, err
	}
	return payload.Repositories, nil
}

func (c *Client) ListTags(ctx context.Context, cfg model.ImageHubConfig, repository string) ([]string, error) {
	req, err := c.newRequest(ctx, http.MethodGet, cfg, fmt.Sprintf("/v2/%s/tags/list", repositoryPath(repository)), nil)
	if err != nil {
		return nil, err
	}

	var payload struct {
		Tags []string `json:"tags"`
	}
	if err := c.doJSON(req, &payload); err != nil {
		return nil, err
	}
	return payload.Tags, nil
}

func (c *Client) GetManifest(ctx context.Context, cfg model.ImageHubConfig, repository, reference string) (model.ManifestPayload, error) {
	req, err := c.newRequest(ctx, http.MethodGet, cfg, fmt.Sprintf("/v2/%s/manifests/%s", repositoryPath(repository), url.PathEscape(reference)), nil)
	if err != nil {
		return model.ManifestPayload{}, err
	}
	req.Header.Set("Accept", strings.Join(manifestAcceptTypes, ", "))

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return model.ManifestPayload{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return model.ManifestPayload{}, readRegistryError(resp)
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return model.ManifestPayload{}, err
	}

	return model.ManifestPayload{
		Digest:    resp.Header.Get("Docker-Content-Digest"),
		MediaType: resp.Header.Get("Content-Type"),
		Body:      body,
		Size:      resp.ContentLength,
	}, nil
}

func (c *Client) PutManifest(ctx context.Context, cfg model.ImageHubConfig, repository, reference, mediaType string, body []byte) error {
	req, err := c.newRequest(ctx, http.MethodPut, cfg, fmt.Sprintf("/v2/%s/manifests/%s", repositoryPath(repository), url.PathEscape(reference)), bytes.NewReader(body))
	if err != nil {
		return err
	}
	if mediaType == "" {
		mediaType = manifestAcceptTypes[0]
	}
	req.Header.Set("Content-Type", mediaType)

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusAccepted {
		return readRegistryError(resp)
	}
	return nil
}

func (c *Client) DeleteManifest(ctx context.Context, cfg model.ImageHubConfig, repository, digest string) error {
	req, err := c.newRequest(ctx, http.MethodDelete, cfg, fmt.Sprintf("/v2/%s/manifests/%s", repositoryPath(repository), url.PathEscape(digest)), nil)
	if err != nil {
		return err
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusAccepted && resp.StatusCode != http.StatusOK {
		return readRegistryError(resp)
	}
	return nil
}

func (c *Client) newRequest(ctx context.Context, method string, cfg model.ImageHubConfig, path string, body io.Reader) (*http.Request, error) {
	baseURL := registryBaseURL(cfg.Domain)

	req, err := http.NewRequestWithContext(ctx, method, baseURL+path, body)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(cfg.Username, cfg.Password)
	req.Header.Set("User-Agent", "rainbond-hub")
	return req, nil
}

func (c *Client) ImportArchive(ctx context.Context, cfg model.ImageHubConfig, repository, tag, archivePath string) error {
	ref, err := c.newReference(cfg, repository, tag)
	if err != nil {
		return err
	}

	img, err := tarball.ImageFromPath(archivePath, nil)
	if err != nil {
		return err
	}

	return crane.Push(img, ref.Name(), c.craneOptions(ctx, cfg)...)
}

func (c *Client) ImportArchiveImage(ctx context.Context, cfg model.ImageHubConfig, archivePath, sourceRef, repository, tag string) error {
	sourceTag, err := name.NewTag(sourceRef)
	if err != nil {
		return err
	}
	targetRef, err := c.newReference(cfg, repository, tag)
	if err != nil {
		return err
	}

	opener := func() (io.ReadCloser, error) {
		return os.Open(archivePath)
	}
	img, err := tarball.Image(opener, &sourceTag)
	if err != nil {
		return err
	}

	return crane.Push(img, targetRef.Name(), c.craneOptions(ctx, cfg)...)
}

func (c *Client) ExportArchive(ctx context.Context, cfg model.ImageHubConfig, repository, tag, archivePath string) error {
	return c.ExportArchives(ctx, cfg, []model.ImageRef{
		{Repository: repository, Tag: tag},
	}, archivePath, nil)
}

func (c *Client) ExportArchives(ctx context.Context, cfg model.ImageHubConfig, items []model.ImageRef, archivePath string, onProgress func(int, int)) error {
	tagToImage := make(map[name.Tag]v1.Image, len(items))
	for index, item := range items {
		ref, err := c.newReference(cfg, item.Repository, item.Tag)
		if err != nil {
			return err
		}

		img, err := crane.Pull(ref.Name(), c.craneOptions(ctx, cfg)...)
		if err != nil {
			return err
		}
		tagToImage[ref] = img
		if onProgress != nil {
			onProgress(index+1, len(items))
		}
	}

	file, err := os.Create(archivePath)
	if err != nil {
		return err
	}
	defer file.Close()

	return tarball.MultiWrite(tagToImage, file)
}

func (c *Client) exportSingleArchive(ctx context.Context, cfg model.ImageHubConfig, repository, tag, archivePath string) error {
	ref, err := c.newReference(cfg, repository, tag)
	if err != nil {
		return err
	}

	img, err := crane.Pull(ref.Name(), c.craneOptions(ctx, cfg)...)
	if err != nil {
		return err
	}

	file, err := os.Create(archivePath)
	if err != nil {
		return err
	}
	defer file.Close()

	return tarball.Write(ref, img, file)
}

func (c *Client) doJSON(req *http.Request, target any) error {
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return readRegistryError(resp)
	}

	return json.NewDecoder(resp.Body).Decode(target)
}

func repositoryPath(repository string) string {
	parts := strings.Split(repository, "/")
	for index, part := range parts {
		parts[index] = url.PathEscape(part)
	}
	return strings.Join(parts, "/")
}

func (c *Client) newReference(cfg model.ImageHubConfig, repository, tag string) (name.Tag, error) {
	ref := fmt.Sprintf("%s/%s:%s", registryHost(cfg.Domain), repository, tag)
	if isInsecureRegistry(cfg.Domain) {
		return name.NewTag(ref, name.Insecure)
	}
	return name.NewTag(ref)
}

func (c *Client) craneOptions(ctx context.Context, cfg model.ImageHubConfig) []crane.Option {
	opts := []crane.Option{
		crane.WithContext(ctx),
		crane.WithAuth(authn.FromConfig(authn.AuthConfig{
			Username: cfg.Username,
			Password: cfg.Password,
		})),
		crane.WithUserAgent("rainbond-hub"),
	}
	if isInsecureRegistry(cfg.Domain) {
		opts = append(opts, crane.Insecure)
	}
	return opts
}

func registryBaseURL(raw string) string {
	raw = resolveRegistryDomain(raw)
	if strings.HasPrefix(raw, "http://") || strings.HasPrefix(raw, "https://") {
		return strings.TrimRight(raw, "/")
	}
	return "http://" + strings.TrimRight(raw, "/")
}

func registryHost(raw string) string {
	raw = resolveRegistryDomain(raw)
	host := strings.TrimPrefix(raw, "http://")
	host = strings.TrimPrefix(host, "https://")
	return strings.TrimRight(host, "/")
}

func isInsecureRegistry(raw string) bool {
	raw = resolveRegistryDomain(raw)
	if strings.HasPrefix(raw, "https://") {
		return false
	}
	return true
}

func resolveRegistryDomain(raw string) string {
	if !isGoodrainAlias(raw) {
		return raw
	}
	if override := strings.TrimSpace(os.Getenv("RBD_HUB_SERVICE_URL")); override != "" {
		return override
	}

	namespace := strings.TrimSpace(os.Getenv("RBD_NAMESPACE"))
	if namespace == "" {
		namespace = "rbd-system"
	}

	clusterDomain := strings.TrimSpace(os.Getenv("RBD_CLUSTER_DOMAIN"))
	if clusterDomain == "" {
		clusterDomain = "cluster.local"
	}

	return fmt.Sprintf("http://rbd-hub.%s.svc.%s:5000", namespace, clusterDomain)
}

func isGoodrainAlias(raw string) bool {
	host := strings.TrimPrefix(raw, "http://")
	host = strings.TrimPrefix(host, "https://")
	host = strings.Split(host, "/")[0]
	host = strings.Split(host, ":")[0]
	return host == "goodrain.me"
}

func readRegistryError(resp *http.Response) error {
	body, _ := io.ReadAll(resp.Body)
	if len(body) == 0 {
		return fmt.Errorf("registry request failed: %s", resp.Status)
	}
	return fmt.Errorf("registry request failed: %s: %s", resp.Status, strings.TrimSpace(string(body)))
}
