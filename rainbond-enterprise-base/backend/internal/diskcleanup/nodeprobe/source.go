package nodeprobe

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// CacheRegistration matches Core's fixed managed build-cache identity protocol.
type CacheRegistration struct {
	StorageID  string `json:"storage_id"`
	Generation string `json:"generation"`
	VolumeUID  string `json:"volume_uid"`
	RootPath   string `json:"root_path"`
}
type CacheSource struct {
	Registration      CacheRegistration
	NodeName, NodeUID string
	Ready             bool
	NodeImageProtocol int
}

// PreparePackages asks Core to derive both fixed package roots from the current
// rbd-chaos mount. The response is usable only when the whole writer set is
// quiescent and the exact requested registration is ready.
func (c *NodeCoordinator) PreparePackages(ctx context.Context, source NodeExecutorLocator) ([]CacheSource, error) {
	if !validNodeLocator(source) {
		return nil, cleanup.ErrInvalid
	}
	data, err := c.post(ctx, "/v2/cleanup/managed-packages/prepare", source)
	if err != nil {
		return nil, err
	}
	var reply struct {
		Bean struct {
			Quiescent     *bool               `json:"quiescent"`
			Protocol      int                 `json:"protocol"`
			Registrations []CacheRegistration `json:"registrations"`
			NodeName      string              `json:"node_name"`
			NodeUID       string              `json:"node_uid"`
			Storages      []struct {
				StorageID   string  `json:"storage_id"`
				Generation  string  `json:"generation"`
				Fingerprint string  `json:"registration_fingerprint"`
				Mode        string  `json:"mode"`
				Revision    *uint64 `json:"revision"`
			} `json:"storages"`
		} `json:"bean"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Bean.Protocol != 1 || reply.Bean.Quiescent == nil || len(reply.Bean.Registrations) != 2 || len(reply.Bean.Storages) != 2 || !validNodeLocator(NodeExecutorLocator{Pod: reply.Bean.NodeName, PodUID: reply.Bean.NodeUID}) {
		return nil, ErrNodeCoordination
	}
	seen := map[string]bool{}
	volumeUID := ""
	result := make([]CacheSource, 0, 2)
	for index, registration := range reply.Bean.Registrations {
		if volumeUID == "" {
			volumeUID = registration.VolumeUID
		}
		rootKind := ""
		switch registration.RootPath {
		case "/grdata/package_build/temp/events":
			rootKind = "upload_events"
		case "/grdata/package_build/components":
			rootKind = "upload_components"
		}
		id := sha256.Sum256([]byte("node-upload-packages\x00" + registration.VolumeUID + "\x00" + rootKind))
		raw, _ := json.Marshal(registration)
		fingerprint := sha256.Sum256(raw)
		storage := reply.Bean.Storages[index]
		if rootKind == "" || seen[rootKind] || registration.VolumeUID != volumeUID || !nodeIdentity.MatchString(registration.Generation) || !nodeIdentity.MatchString(registration.VolumeUID) || registration.StorageID != hex.EncodeToString(id[:]) || storage.StorageID != registration.StorageID || storage.Generation != registration.Generation || storage.Fingerprint != hex.EncodeToString(fingerprint[:]) || storage.Revision == nil || (*storage.Revision == 0 && storage.Mode != "collecting") {
			return nil, ErrNodeCoordination
		}
		seen[rootKind] = true
		result = append(result, CacheSource{Registration: registration, NodeName: reply.Bean.NodeName, NodeUID: reply.Bean.NodeUID, Ready: *reply.Bean.Quiescent && storage.Mode == "ready"})
	}
	return result, nil
}

// PrepareCache asks Core to derive storage identity from the current system
// builder. New enrollment stays collecting; this client never promotes readiness.
func (c *NodeCoordinator) PrepareCache(ctx context.Context, source NodeExecutorLocator) (CacheSource, error) {
	var denied CacheSource
	if !validNodeLocator(source) {
		return denied, cleanup.ErrInvalid
	}
	data, err := c.post(ctx, "/v2/cleanup/managed-cache/prepare", source)
	if err != nil {
		return denied, err
	}
	var reply struct {
		Bean struct {
			Quiescent         *bool             `json:"quiescent"`
			NodeImageProtocol int               `json:"node_image_protocol"`
			Protocol          int               `json:"protocol"`
			Registration      CacheRegistration `json:"registration"`
			NodeName          string            `json:"node_name"`
			NodeUID           string            `json:"node_uid"`
			Storage           struct {
				StorageID   string  `json:"storage_id"`
				Generation  string  `json:"generation"`
				Fingerprint string  `json:"registration_fingerprint"`
				Mode        string  `json:"mode"`
				Revision    *uint64 `json:"revision"`
			} `json:"storage"`
		} `json:"bean"`
	}
	if json.Unmarshal(data, &reply) != nil || reply.Bean.Protocol != 1 {
		return denied, ErrNodeCoordination
	}
	b := reply.Bean
	r := b.Registration
	id := sha256.Sum256([]byte("managed-build-cache\x00" + r.VolumeUID))
	raw, _ := json.Marshal(r)
	fingerprint := sha256.Sum256(raw)
	if r.StorageID != hex.EncodeToString(id[:]) || !nodeIdentity.MatchString(r.Generation) || !nodeIdentity.MatchString(r.VolumeUID) || r.RootPath != "/cache/build" || !validNodeLocator(NodeExecutorLocator{Pod: b.NodeName, PodUID: b.NodeUID}) || b.Storage.StorageID != r.StorageID || b.Storage.Generation != r.Generation || b.Storage.Fingerprint != hex.EncodeToString(fingerprint[:]) || b.Storage.Revision == nil || (*b.Storage.Revision == 0 && b.Storage.Mode != "collecting") {
		return denied, ErrNodeCoordination
	}
	return CacheSource{Registration: r, NodeName: b.NodeName, NodeUID: b.NodeUID, Ready: b.Storage.Mode == "ready" && b.Quiescent != nil && *b.Quiescent, NodeImageProtocol: b.NodeImageProtocol}, nil
}

// Resolve verifies a selected cache or package target against the current
// system source and its independently certified Core registration.
func (s *DispatchStore) Resolve(ctx context.Context, resource cleanup.Resource, source NodeExecutorLocator) (CacheSource, NodeSelection, error) {
	if s.client == nil || !validManagedResource(resource) || (resource.ResourceType != "cache" && resource.ResourceType != "images" && resource.ResourceType != "node_upload_package") {
		return CacheSource{}, NodeSelection{}, cleanup.ErrUnsupported
	}
	observed := CacheSource{}
	var err error
	if resource.ResourceType == "cache" || resource.ResourceType == "images" {
		observed, err = s.client.PrepareCache(ctx, source)
	} else {
		var packages []CacheSource
		packages, err = s.client.PreparePackages(ctx, source)
		for _, candidate := range packages {
			if candidate.Registration.StorageID == resource.ManagedTarget.StorageID {
				observed = candidate
			}
		}
		if err == nil && observed.Registration.StorageID == "" {
			err = ErrNodeCoordination
		}
	}
	if err != nil {
		return CacheSource{}, NodeSelection{}, err
	}
	if observed.NodeUID != resource.NodeUID || observed.NodeName != resource.Node || observed.Registration.StorageID != resource.ManagedTarget.StorageID {
		return CacheSource{}, NodeSelection{}, cleanup.ErrConflict
	}
	if resource.ResourceType == "images" && observed.NodeImageProtocol != 1 {
		return observed, NodeSelection{}, cleanup.ErrUnsupported
	}
	if !observed.Ready {
		return observed, NodeSelection{}, ErrNodeBusy
	}
	return observed, NodeSelection{SourcePod: source.Pod, SourceUID: source.PodUID, NodeName: resource.Node, Target: *resource.ManagedTarget, ImageMetadata: resource.ImageMetadata}, nil
}
