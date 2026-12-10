package nodeprobe

import (
	"context"
	"encoding/hex"
	"path/filepath"
	"strings"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func validManagedEntry(entry string) bool {
	if packageIdentity.MatchString(entry) {
		return true
	}
	parts := strings.Split(filepath.ToSlash(entry), "/")
	return len(parts) == 3 && packageIdentity.MatchString(parts[0]) && parts[1] == "events" && packageIdentity.MatchString(parts[2])
}

func managedRootKind(resource cleanup.Resource) string {
	if resource.Category == "nodeResources" && resource.ResourceType != "" && rootSources[resource.ResourceType] != "" && !strings.HasPrefix(resource.ResourceType, "upload_") {
		return resource.ResourceType
	}
	if resource.Category == "uploads" && resource.ResourceType == "node_upload_package" {
		switch resource.Source {
		case "node_upload_events":
			return "upload_events"
		case "node_upload_components":
			return "upload_components"
		}
	}
	return ""
}

func validManagedResource(resource cleanup.Resource) bool {
	if resource.ResourceType == "images" {
		return validManagedImage(resource)
	}
	target := resource.ManagedTarget
	kind := managedRootKind(resource)
	if target == nil || target.Kind != "" || kind == "" || resource.Source != rootSources[kind] || resource.NodeUID == "" || target.NodeUID != resource.NodeUID || target.StorageID == "" || target.StorageID != resource.Owner || target.Entry != resource.Name || !validManagedEntry(target.Entry) {
		return false
	}
	if resource.Category == "nodeResources" && strings.ContainsAny(target.Entry, "/\\") {
		return false
	}
	fingerprint, err := hex.DecodeString(target.Fingerprint)
	if err != nil || len(fingerprint) != 32 || hex.EncodeToString(fingerprint) != target.Fingerprint {
		return false
	}
	scope := resource.Cluster + "/" + target.StorageID
	if resource.Category == "uploads" {
		scope = resource.Cluster + "/" + resource.NodeUID + "/" + target.StorageID
		event := target.Entry
		if kind == "upload_components" {
			event = strings.Split(filepath.ToSlash(target.Entry), "/")[2]
		}
		artifact, valid := cleanup.UploadEventArtifactID(resource.Cluster, event)
		if !valid || resource.ArtifactID != artifact {
			return false
		}
	}
	return resource.ID == resourceID(scope, kind, target.Entry)
}

// ResolveManagedResource binds a saved scan selection to the executing node's
// administrator-configured root. The display Path is never an execution input.
func ResolveManagedResource(config Config, resource cleanup.Resource) (string, ManagedTarget, error) {
	if !validManagedResource(resource) || config.NodeUID != resource.NodeUID || config.Region != resource.Cluster || config.Node != resource.Node {
		return "", ManagedTarget{}, cleanup.ErrConflict
	}
	path := ""
	kind := managedRootKind(resource)
	for _, root := range config.Roots {
		if root.StorageID == resource.ManagedTarget.StorageID && root.Kind == kind {
			if path != "" {
				return "", ManagedTarget{}, cleanup.ErrConflict
			}
			path = root.Path
		}
	}
	if path == "" {
		return "", ManagedTarget{}, cleanup.ErrUnsupported
	}
	return path, *resource.ManagedTarget, nil
}

// ExecuteManagedResourceDeletion connects an authorized saved scan item to its
// configured node executor. Eligibility alone never replaces native admission.
func ExecuteManagedResourceDeletion(ctx context.Context, config Config, stateDir, operation string, resource cleanup.Resource, admit ManagedAdmission) (ManagedExecution, error) {
	if !resource.Selectable() || resource.Protection != "" || resource.Retirement != nil || len(resource.Actions) != 0 {
		return ManagedExecution{}, cleanup.ErrUnsupported
	}
	path, target, err := ResolveManagedResource(config, resource)
	if err != nil {
		return ManagedExecution{}, err
	}
	return ExecuteManagedDeletion(ctx, stateDir, operation, path, target, admit)
}
