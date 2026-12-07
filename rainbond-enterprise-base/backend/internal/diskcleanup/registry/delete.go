package registry

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var ErrDeletion = errors.New("registry deletion not confirmed")
var ErrAuthorization = errors.New("registry deletion authorization rejected")
var repositoryPattern = regexp.MustCompile(`^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$`)

// ManifestDeletionFence is implemented by a trusted platform coordinator, never
// by browser input. It must recheck complete cross-cluster references (including
// tags and multi-arch parents) and prevent changes affecting the selected
// manifest until action returns. Unrelated pushes need not be stopped. A reference snapshot or a process-local mutex is NOT a
// valid fence. No production implementation is enabled until writers cooperate.
type ManifestDeletionFence interface {
	WithManifestDeletion(context.Context, cleanup.Resource, func(context.Context) error) error
}

type deletionPermitKey struct{}
type deletionPermit struct {
	resourceID, artifactID, cluster, value string
}

// WithManifestDeletionPermit is called by the trusted coordinator after it has
// fenced and rechecked this target. It never replaces the reference fence and
// must not be populated from browser input or incoming request headers.
func WithManifestDeletionPermit(ctx context.Context, resource cleanup.Resource, permit string) (context.Context, error) {
	if ctx == nil || resource.Locator == nil || resource.Locator.Kind != "registry_manifest" || resource.Cluster == "" || len(permit) == 0 || len(permit) > 8192 || strings.IndexFunc(permit, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		return nil, cleanup.ErrInvalid
	}
	id, err := resource.Locator.ResourceID(resource.Cluster)
	artifact, artifactErr := resource.Locator.ArtifactID()
	if err != nil || artifactErr != nil || id != resource.ID || artifact != resource.ArtifactID {
		return nil, cleanup.ErrInvalid
	}
	return context.WithValue(ctx, deletionPermitKey{}, deletionPermit{resource.ID, resource.ArtifactID, resource.Cluster, permit}), nil
}

// DeleteManifest deletes only the exact selected manifest, never its blobs or
// child manifests. pending_gc means manifest absence was verified; it does not
// mean any disk space was reclaimed. Ambiguous writes are never replayed here.
func (c *Collector) DeleteManifest(ctx context.Context, resource cleanup.Resource, fence ManifestDeletionFence) (cleanup.ItemResult, error) {
	receipt := cleanup.ItemResult{ResourceID: resource.ID, State: "failed"}
	if resource.Locator == nil || resource.Category != "registry_unreferenced" || resource.Cluster == "" {
		return receipt, cleanup.ErrInvalid
	}
	locator := *resource.Locator
	id, err := locator.ResourceID(resource.Cluster)
	artifact, artifactErr := locator.ArtifactID()
	if err != nil || artifactErr != nil || resource.ID != id || resource.ArtifactID != artifact ||
		locator.Kind != "registry_manifest" || locator.StorageID != c.base.Scheme+"://"+c.base.Host ||
		len(locator.Repository) > 255 || !repositoryPattern.MatchString(locator.Repository) {
		return receipt, cleanup.ErrInvalid
	}
	if fence == nil {
		return receipt, cleanup.ErrUnsupported
	}
	var lifecycle sync.Mutex
	called, closed, finished := false, false, false
	done := make(chan struct{})
	execution, cancelExecution := context.WithCancel(ctx)
	defer cancelExecution()
	var actionErr error
	fenceErr := fence.WithManifestDeletion(ctx, resource, func(locked context.Context) error {
		lifecycle.Lock()
		if closed || called {
			lifecycle.Unlock()
			return cleanup.ErrConflict
		}
		called = true
		lifecycle.Unlock()
		defer func() { lifecycle.Lock(); finished = true; close(done); lifecycle.Unlock() }()
		// Both caller cancellation and the coordinator's protected scope apply.
		actionContext, cancelAction := context.WithCancel(locked)
		stop := context.AfterFunc(execution, cancelAction)
		if execution.Err() != nil {
			cancelAction()
		}
		defer stop()
		defer cancelAction()
		locked = actionContext
		actionErr = func() error {
			if err := locked.Err(); err != nil {
				return err
			}
			if c.storageRoot != "" {
				graph, err := c.Graph(locked)
				if err != nil {
					return ErrDeletion
				}
				if _, err = graph.PlanRemoval([]ManifestKey{{Repository: locator.Repository, Digest: locator.Digest}}); err != nil {
					return cleanup.ErrConflict
				}
				expected := append([]string{}, resource.Tags...)
				sort.Strings(expected)
				for _, node := range graph.Manifests {
					if node.Repository != locator.Repository || node.Digest != locator.Digest {
						continue
					}
					current := append([]string{}, node.Tags...)
					sort.Strings(current)
					if !reflect.DeepEqual(current, expected) {
						return cleanup.ErrConflict
					}
				}
			}
			// Re-read by digest while fenced and verify content independently.
			if _, _, err := c.readManifest(locked, locator.Repository, locator.Digest, map[string]map[string]uint64{}, 0); err != nil {
				return ErrDeletion
			}
			target := c.target("/v2/" + locator.Repository + "/manifests/" + locator.Digest)
			req, err := http.NewRequestWithContext(locked, http.MethodDelete, target.String(), nil)
			if err != nil {
				return cleanup.ErrInvalid
			}
			if c.username != "" {
				req.SetBasicAuth(c.username, c.password)
			}
			if permit, exists := locked.Value(deletionPermitKey{}).(deletionPermit); exists {
				if permit.resourceID != resource.ID || permit.artifactID != resource.ArtifactID || permit.cluster != resource.Cluster {
					return cleanup.ErrConflict
				}
				req.Header.Set("X-Rainbond-Cleanup-Permit", permit.value)
			}
			receipt.State = "unknown"
			resp, err := c.client.Do(req)
			if err != nil {
				return ErrDeletion
			}
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusAccepted {
				if resp.StatusCode == 400 || resp.StatusCode == 401 || resp.StatusCode == 403 || resp.StatusCode == 404 || resp.StatusCode == 405 {
					receipt.State = "failed"
				}
				if resp.StatusCode == 401 || resp.StatusCode == 403 {
					return ErrAuthorization
				}
				return ErrDeletion
			}
			probe, _ := http.NewRequestWithContext(locked, http.MethodGet, target.String(), nil)
			probe.Header.Set("Accept", "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json")
			if c.username != "" {
				probe.SetBasicAuth(c.username, c.password)
			}
			verified, err := c.client.Do(probe)
			if err != nil {
				return ErrDeletion
			}
			defer verified.Body.Close()
			raw, err := io.ReadAll(io.LimitReader(verified.Body, 65537))
			var body struct {
				Errors []struct {
					Code string `json:"code"`
				} `json:"errors"`
			}
			if err != nil || len(raw) > 65536 || verified.StatusCode != 404 || json.Unmarshal(raw, &body) != nil || len(body.Errors) != 1 || body.Errors[0].Code != "MANIFEST_UNKNOWN" {
				return ErrDeletion
			}
			receipt.State = "pending_gc"
			return nil
		}()
		return actionErr
	})
	lifecycle.Lock()
	closed = true
	wasCalled, unfinished := called, called && !finished
	lifecycle.Unlock()
	if unfinished {
		// A coordinator returning before its action finishes has released its
		// protection too early. Cancel, join and retain an uncertain receipt.
		cancelExecution()
		<-done
		receipt.State = "unknown"
		return receipt, ErrDeletion
	}
	if wasCalled {
		<-done
	}
	if fenceErr != nil {
		if receipt.State == "pending_gc" {
			receipt.State = "unknown"
		}
		if errors.Is(fenceErr, ErrAuthorization) {
			return receipt, ErrAuthorization
		}
		return receipt, ErrDeletion
	}
	if !wasCalled {
		return receipt, cleanup.ErrUnsupported
	}
	return receipt, actionErr
}
