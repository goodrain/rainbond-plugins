package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func (c *Collector) VerifyManifest(ctx context.Context, resource cleanup.Resource) cleanup.ResourceVerification {
	result := cleanup.ResourceVerification{ResourceID: resource.ID, State: "unknown", ErrorCode: "VERIFICATION_UNAVAILABLE"}
	if resource.Locator == nil || resource.Cluster == "" || resource.Category != "registry_unreferenced" {
		return result
	}
	locator := *resource.Locator
	id, err := locator.ResourceID(resource.Cluster)
	artifact, artifactErr := locator.ArtifactID()
	if err != nil || artifactErr != nil || id != resource.ID || artifact != resource.ArtifactID || locator.Kind != "registry_manifest" || locator.StorageID != c.base.Scheme+"://"+c.base.Host || len(locator.Repository) > 255 || !repositoryPattern.MatchString(locator.Repository) {
		return result
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.target("/v2/"+locator.Repository+"/manifests/"+locator.Digest).String(), nil)
	if err != nil {
		return result
	}
	req.Header.Set("Accept", "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json")
	req.Header.Set("Cache-Control", "no-cache")
	if c.username != "" {
		req.SetBasicAuth(c.username, c.password)
	}
	response, err := c.client.Do(req)
	if err != nil {
		return result
	}
	defer response.Body.Close()
	if response.StatusCode == 401 || response.StatusCode == 403 {
		result.ErrorCode = "VERIFICATION_AUTHORIZATION_DENIED"
		return result
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, (8<<20)+1))
	if err != nil || len(raw) > 8<<20 {
		return result
	}
	if response.StatusCode == 200 {
		digest := sha256.Sum256(raw)
		if "sha256:"+hex.EncodeToString(digest[:]) == locator.Digest {
			result.State, result.ErrorCode = "present", ""
		}
		return result
	}
	var body struct {
		Errors []struct {
			Code string `json:"code"`
		} `json:"errors"`
	}
	if response.StatusCode == 404 && len(raw) <= 65536 && json.Unmarshal(raw, &body) == nil && len(body.Errors) == 1 && body.Errors[0].Code == "MANIFEST_UNKNOWN" {
		result.State, result.ErrorCode = "absent", ""
	}
	return result
}
