package nodeprobe

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestRuntimeInventoryBindsNativeImageMetadata(t *testing.T) {
	imageID := "sha256:" + strings.Repeat("a", 64)
	run := func(_ context.Context, args ...string) ([]byte, error) {
		if args[4] == "images" {
			return []byte(`{"images":[{"id":"` + imageID + `","repoTags":["example/app:old"],"repoDigests":[],"size":123}]}`), nil
		}
		return []byte(`{"containers":[]}`), nil
	}
	config := Config{Region: "rainbond", Node: "node", NodeUID: "uid", RuntimeEndpoint: "unix:///runtime/containerd.sock", Roots: []Root{{Kind: "cache", StorageID: "store", Path: "/cache/build"}}}
	rows, status := readRuntime(context.Background(), config, run, time.Now())
	if status != "ready" || len(rows) != 1 || rows[0].ManagedTarget == nil {
		t.Fatal("runtime image has no immutable deletion target")
	}
	if _, err := ResolveCRIResource(config, rows[0]); err != nil {
		t.Fatal(err)
	}
	rows[0].ImageMetadata = strings.Replace(rows[0].ImageMetadata, "old", "changed", 1)
	if _, err := ResolveCRIResource(config, rows[0]); err == nil {
		t.Fatal("changed image aliases accepted")
	}
}

func TestNativeImageReferencesUseTagsAndManifestDigests(t *testing.T) {
	m := imageMetadata{ID: "sha256:" + strings.Repeat("a", 64), Tags: []string{"example/app:old"}, Digests: []string{"example/app@sha256:" + strings.Repeat("b", 64)}}
	for _, ref := range []string{m.ID, "docker.io/example/app:old", "mirror.test/app@sha256:" + strings.Repeat("b", 64)} {
		if !imageReferenced(m, []string{ref}) {
			t.Fatal("reference lost", ref)
		}
	}
	if imageReferenced(m, []string{"example/app:new"}) {
		t.Fatal("unrelated image protected")
	}
}
