package nodeprobe

import (
	"encoding/hex"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func validManagedImage(r cleanup.Resource) bool {
	t := r.ManagedTarget
	if t == nil || t.Kind != "images" || r.Category != "nodeResources" || r.Source != "cri_images" || r.NodeUID == "" || t.NodeUID != r.NodeUID || t.StorageID == "" || r.Owner != t.StorageID || !validCRIEndpoint(r.Runtime) || !criImageID.MatchString("sha256:"+t.Entry) {
		return false
	}
	if _, err := decodeImageMetadata(r.ImageMetadata, t.Entry, t.Fingerprint); err != nil {
		return false
	}
	f, err := hex.DecodeString(t.Fingerprint)
	return err == nil && len(f) == 32 && hex.EncodeToString(f) == t.Fingerprint && r.ID == resourceID(r.Cluster+"/"+r.NodeUID, "cri_image", "sha256:"+t.Entry)
}

// ResolveCRIResource pins the runtime endpoint observed by the trusted collector.
// The shared builder registration supplies coordination, not a filesystem path
// to delete; only an immutable CRI image ID is passed to the runtime.
func ResolveCRIResource(c Config, r cleanup.Resource) (CRIImageTarget, error) {
	if !validManagedImage(r) || c.NodeUID != r.NodeUID || c.Node != r.Node || c.Region != r.Cluster || c.RuntimeEndpoint != r.Runtime {
		return CRIImageTarget{}, cleanup.ErrConflict
	}
	matched := false
	for _, root := range c.Roots {
		if root.Kind == "cache" && root.StorageID == r.ManagedTarget.StorageID {
			if matched {
				return CRIImageTarget{}, cleanup.ErrConflict
			}
			matched = true
		}
	}
	if !matched {
		return CRIImageTarget{}, cleanup.ErrUnsupported
	}
	t := r.ManagedTarget
	return CRIImageTarget{NodeUID: t.NodeUID, Endpoint: c.RuntimeEndpoint, ImageID: "sha256:" + t.Entry, Fingerprint: t.Fingerprint}, nil
}
