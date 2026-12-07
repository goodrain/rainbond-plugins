package cleanup

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"regexp"
	"strings"
)

// StorageID identifies the configured logical store, not a physical capacity domain.
// Locators are collected server-side, never accepted as browser deletion parameters.
type ResourceLocator struct {
	Kind       string `json:"kind"`
	StorageID  string `json:"storageId"`
	Repository string `json:"repository,omitempty"`
	Digest     string `json:"digest,omitempty"`
	Bucket     string `json:"bucket,omitempty"`
	Key        string `json:"key,omitempty"`
	VersionID  string `json:"versionId,omitempty"`
	UploadID   string `json:"uploadId,omitempty"`
	ETag       string `json:"etag,omitempty"`
}

var manifestDigest = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)

func (l ResourceLocator) ResourceID(cluster string) (string, error) {
	if cluster == "" {
		return "", ErrInvalid
	}
	return l.identity(cluster)
}

// ArtifactID joins references across clusters sharing the same configured store.
// ResourceID remains cluster-scoped for UI selections and task authorization.
func (l ResourceLocator) ArtifactID() (string, error) { return l.identity("") }

func (l ResourceLocator) identity(cluster string) (string, error) {
	if l.StorageID == "" {
		return "", ErrInvalid
	}
	for _, value := range []string{cluster, l.StorageID, l.Repository, l.Digest, l.Bucket, l.Key, l.VersionID, l.UploadID, l.ETag} {
		if strings.ContainsRune(value, 0) {
			return "", ErrInvalid
		}
	}
	if l.Kind == "registry_manifest" {
		if l.Repository == "" || strings.Contains(l.Repository, "..") || strings.ContainsAny(l.Repository, "?\\#") || strings.HasPrefix(l.Repository, "/") || !manifestDigest.MatchString(l.Digest) || l.Bucket != "" || l.Key != "" || l.VersionID != "" || l.UploadID != "" || l.ETag != "" {
			return "", ErrInvalid
		}
	} else {
		if l.Bucket == "" || strings.ContainsAny(l.Bucket, "/\\") || l.Key == "" || l.Repository != "" || l.Digest != "" {
			return "", ErrInvalid
		}
		switch l.Kind {
		case "object":
			if l.ETag == "" || l.VersionID != "" || l.UploadID != "" {
				return "", ErrInvalid
			}
		case "object_version":
			if l.VersionID == "" || l.UploadID != "" || l.ETag != "" {
				return "", ErrInvalid
			}
		case "multipart":
			if l.UploadID == "" || l.VersionID != "" || l.ETag != "" {
				return "", ErrInvalid
			}
		default:
			return "", ErrInvalid
		}
	}
	raw, err := json.Marshal(struct {
		Cluster string
		Locator ResourceLocator
	}{cluster, l})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}
