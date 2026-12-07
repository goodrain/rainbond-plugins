package cleanup

import (
	"strings"
	"testing"
)

func TestLocatorUsesExactObjectIdentity(t *testing.T) {
	locators := []ResourceLocator{
		{Kind: "registry_manifest", StorageID: "https://registry.invalid", Repository: "team/app", Digest: "sha256:" + strings.Repeat("a", 64)},
		{Kind: "object", StorageID: "https://objects.invalid", Bucket: "bucket", Key: "tmp/object", ETag: "revision-a"},
		{Kind: "object_version", StorageID: "https://objects.invalid", Bucket: "bucket", Key: "tmp/object", VersionID: "v1"},
		{Kind: "multipart", StorageID: "https://objects.invalid", Bucket: "bucket", Key: "tmp/object", UploadID: "u1"},
	}
	seen := map[string]bool{}
	for _, locator := range locators {
		id, err := locator.ResourceID("region")
		if err != nil || seen[id] {
			t.Fatal("invalid/colliding identity", err)
		}
		seen[id] = true
		again, err := locator.ResourceID("region")
		if err != nil || id != again {
			t.Fatal("unstable identity")
		}
		other, err := locator.ResourceID("another")
		if err != nil || id == other {
			t.Fatal("cross-region identity collision")
		}
		artifact, err := locator.ArtifactID()
		if err != nil || artifact == id || artifact == other {
			t.Fatal("shared artifact identity must be independent from cluster selection IDs", err)
		}
	}
	l := locators[2]
	a, _ := l.ResourceID("region")
	l.VersionID = "v2"
	b, _ := l.ResourceID("region")
	if a == b {
		t.Fatal("versions collide")
	}
}

func TestIncompleteOrAmbiguousLocatorsFailClosed(t *testing.T) {
	for _, locator := range []ResourceLocator{
		{},
		{Kind: "object", StorageID: "s", Bucket: "b", Key: "k"},
		{Kind: "object_version", StorageID: "s", Bucket: "b", Key: "k"},
		{Kind: "multipart", StorageID: "s", Bucket: "b", Key: "k"},
		{Kind: "object_version", StorageID: "s", Bucket: "b", Key: "k", VersionID: "v", UploadID: "u"},
		{Kind: "registry_manifest", StorageID: "s", Repository: "app", Digest: "latest"},
		{Kind: "registry_manifest", StorageID: "s", Repository: "../app", Digest: "sha256:" + strings.Repeat("a", 64)},
	} {
		if _, err := locator.ResourceID("region"); err == nil {
			t.Fatal("ambiguous locator accepted", locator.Kind)
		}
	}
}
