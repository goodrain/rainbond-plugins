package kube

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"syscall"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/statefile"
)

type versionCleanupActions struct {
	Retire         func(context.Context, cleanup.Resource, string) error
	InspectRecord  func(context.Context, cleanup.Resource, string) (string, error)
	DeleteManifest func(context.Context, cleanup.Resource) (cleanup.ItemResult, error)
	VerifyManifest func(context.Context, cleanup.Resource) cleanup.ResourceVerification
}

type versionManifestJournal struct {
	Target cleanup.ManifestTarget `json:"target"`
	State  string                 `json:"state"`
}

type versionCleanupJournal struct {
	Protocol    int                      `json:"protocol"`
	TaskID      string                   `json:"taskId"`
	ResourceID  string                   `json:"resourceId"`
	Fingerprint string                   `json:"fingerprint"`
	RecordState string                   `json:"recordState"`
	Manifests   []versionManifestJournal `json:"manifests"`
}

type versionCleanupStore struct{ directory string }

var versionTaskID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

func newVersionCleanupStore(directory string) (*versionCleanupStore, error) {
	info, err := os.Lstat(directory)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, cleanup.ErrInvalid
	}
	absolute, err := filepath.Abs(directory)
	if err != nil || filepath.Clean(absolute) == string(os.PathSeparator) {
		return nil, cleanup.ErrInvalid
	}
	return &versionCleanupStore{directory: absolute}, nil
}

func validVersionCleanupResource(resource cleanup.Resource) bool {
	if resource.ID == "" || resource.Cluster == "" || resource.Retirement == nil || resource.Protection != "" || len(resource.ManifestTargets) == 0 || !resource.Selectable() {
		return false
	}
	if !((resource.Category == "rollbacks" && resource.ResourceType == "build_version" && resource.Retirement.Kind == "build_version") || (resource.Category == "templates" && resource.ResourceType == "template_version" && resource.Retirement.Kind == "template_version")) {
		return false
	}
	seen := map[string]bool{}
	for _, target := range resource.ManifestTargets {
		resourceID, err := target.Locator.ResourceID(resource.Cluster)
		artifactID, artifactErr := target.Locator.ArtifactID()
		if err != nil || artifactErr != nil || target.Locator.Kind != "registry_manifest" || target.ResourceID != resourceID || target.ArtifactID != artifactID || seen[target.ResourceID] {
			return false
		}
		seen[target.ResourceID] = true
	}
	return true
}

func versionResourceFingerprint(resource cleanup.Resource) (string, error) {
	if !validVersionCleanupResource(resource) {
		return "", cleanup.ErrInvalid
	}
	raw, err := json.Marshal(resource)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:]), nil
}

func (s *versionCleanupStore) journalPath(taskID, resourceID string) string {
	digest := sha256.Sum256([]byte(taskID + "\x00" + resourceID))
	return filepath.Join(s.directory, hex.EncodeToString(digest[:]))
}

func decodeVersionCleanupJournal(data []byte, taskID string, resource cleanup.Resource) (versionCleanupJournal, error) {
	var journal versionCleanupJournal
	fingerprint, err := versionResourceFingerprint(resource)
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err != nil || decoder.Decode(&journal) != nil || decoder.Decode(&struct{}{}) != io.EOF || journal.Protocol != 1 || journal.TaskID != taskID || journal.ResourceID != resource.ID || journal.Fingerprint != fingerprint || len(journal.Manifests) != len(resource.ManifestTargets) {
		return journal, cleanup.ErrConflict
	}
	for n := range journal.Manifests {
		expected, actual := resource.ManifestTargets[n], journal.Manifests[n]
		rawExpected, _ := json.Marshal(expected)
		rawActual, _ := json.Marshal(actual.Target)
		if !bytes.Equal(rawExpected, rawActual) {
			return journal, cleanup.ErrConflict
		}
	}
	return journal, nil
}

func (s *versionCleanupStore) withJournal(taskID string, resource cleanup.Resource, create bool, action func(*versionCleanupJournal, func() error) cleanup.ItemResult) (cleanup.ItemResult, error) {
	unknown := cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	if s == nil || !versionTaskID.MatchString(taskID) || !validVersionCleanupResource(resource) || action == nil {
		return unknown, cleanup.ErrInvalid
	}
	base := s.journalPath(taskID, resource.ID)
	lock, err := os.OpenFile(base+".lock", os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return unknown, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return unknown, cleanup.ErrConflict
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)
	path := base + ".json"
	fingerprint, _ := versionResourceFingerprint(resource)
	journal := versionCleanupJournal{Protocol: 1, TaskID: taskID, ResourceID: resource.ID, Fingerprint: fingerprint, RecordState: "pending", Manifests: make([]versionManifestJournal, len(resource.ManifestTargets))}
	for n, target := range resource.ManifestTargets {
		journal.Manifests[n] = versionManifestJournal{Target: target, State: "pending"}
	}
	file, openErr := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if openErr == nil {
		data, readErr := io.ReadAll(io.LimitReader(file, 65537))
		file.Close()
		if readErr != nil || len(data) > 65536 {
			return unknown, cleanup.ErrConflict
		}
		journal, err = decodeVersionCleanupJournal(data, taskID, resource)
		if err != nil {
			return unknown, err
		}
		if create {
			return unknown, cleanup.ErrConflict
		}
	} else if !errors.Is(openErr, os.ErrNotExist) || !create {
		if errors.Is(openErr, os.ErrNotExist) {
			return unknown, os.ErrNotExist
		}
		return unknown, openErr
	}
	persist := func() error {
		raw, err := json.Marshal(journal)
		if err != nil {
			return err
		}
		return statefile.Write(path, raw)
	}
	if create {
		if err := persist(); err != nil {
			return unknown, err
		}
	}
	return action(&journal, persist), nil
}

func manifestCleanupResource(version cleanup.Resource, target cleanup.ManifestTarget) cleanup.Resource {
	known := true
	locator := target.Locator
	return cleanup.Resource{ID: target.ResourceID, ArtifactID: target.ArtifactID, Cluster: version.Cluster, Category: "registry_unreferenced", ResourceType: "images", Name: locator.Repository + "@" + locator.Digest, Locator: &locator, Tags: append([]string(nil), target.Tags...), SizeBytes: target.SizeBytes, SizeKnown: &known, Observed: true, Decision: "direct"}
}

func validVersionActions(actions versionCleanupActions) bool {
	return actions.Retire != nil && actions.InspectRecord != nil && actions.DeleteManifest != nil && actions.VerifyManifest != nil
}

func (s *versionCleanupStore) Execute(ctx context.Context, taskID string, resource cleanup.Resource, actions versionCleanupActions) (cleanup.ItemResult, error) {
	if !validVersionActions(actions) {
		return cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}, cleanup.ErrUnsupported
	}
	var executionErr error
	receipt, err := s.withJournal(taskID, resource, true, func(journal *versionCleanupJournal, persist func() error) cleanup.ItemResult {
		unknown := cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
		journal.RecordState = "started"
		if err := persist(); err != nil {
			executionErr = err
			return unknown
		}
		operationID := retirementOperationID(taskID, resource.ID)
		if err := actions.Retire(ctx, resource, operationID); err != nil {
			executionErr = err
			return unknown
		}
		journal.RecordState = "absent"
		if err := persist(); err != nil {
			executionErr = err
			return unknown
		}
		for n := range journal.Manifests {
			journal.Manifests[n].State = "started"
			if err := persist(); err != nil {
				executionErr = err
				return unknown
			}
			manifest := manifestCleanupResource(resource, journal.Manifests[n].Target)
			result, err := actions.DeleteManifest(ctx, manifest)
			if err != nil || result.ResourceID != manifest.ID || result.State != "pending_gc" {
				journal.Manifests[n].State = "unknown"
				_ = persist()
				if err == nil {
					err = cleanup.ErrNeedsVerification
				}
				executionErr = err
				return unknown
			}
			journal.Manifests[n].State = "pending_gc"
			if err := persist(); err != nil {
				executionErr = err
				return unknown
			}
		}
		return cleanup.ItemResult{ResourceID: resource.ID, State: "pending_gc"}
	})
	if err != nil {
		return receipt, err
	}
	return receipt, executionErr
}

func (s *versionCleanupStore) Reconcile(ctx context.Context, taskID string, resource cleanup.Resource, actions versionCleanupActions) cleanup.ItemResult {
	unknown := cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	if !validVersionActions(actions) {
		return unknown
	}
	receipt, err := s.withJournal(taskID, resource, false, func(journal *versionCleanupJournal, persist func() error) cleanup.ItemResult {
		operationID := retirementOperationID(taskID, resource.ID)
		state, err := actions.InspectRecord(ctx, resource, operationID)
		if err != nil || state != "absent" {
			return unknown
		}
		journal.RecordState = "absent"
		for n := range journal.Manifests {
			manifest := manifestCleanupResource(resource, journal.Manifests[n].Target)
			verified := actions.VerifyManifest(ctx, manifest)
			if verified.ResourceID != manifest.ID || verified.State != "absent" {
				return unknown
			}
			journal.Manifests[n].State = "pending_gc"
		}
		if persist() != nil {
			return unknown
		}
		return cleanup.ItemResult{ResourceID: resource.ID, State: "pending_gc"}
	})
	if err != nil {
		return unknown
	}
	return receipt
}

func (s *versionCleanupStore) CanReconcile(taskID string, resource cleanup.Resource) bool {
	if s == nil || !versionTaskID.MatchString(taskID) || !validVersionCleanupResource(resource) {
		return false
	}
	_, err := s.withJournal(taskID, resource, false, func(*versionCleanupJournal, func() error) cleanup.ItemResult {
		return cleanup.ItemResult{ResourceID: resource.ID, State: "unknown"}
	})
	return err == nil
}
