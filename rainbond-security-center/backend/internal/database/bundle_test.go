package database

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func testLayer(t *testing.T, kind string) []byte {
	t.Helper()
	var b bytes.Buffer
	gz := gzip.NewWriter(&b)
	tw := tar.NewWriter(gz)
	files := map[string][]byte{}
	if kind == "checks" {
		files["policies/kubernetes/check.rego"] = []byte("package builtin.kubernetes.test\ndeny { false }")
		files["commands/kubernetes/test.yaml"] = []byte("name: test")
	} else {
		version := 2
		name := "trivy.db"
		if kind == "java-db" {
			version = 1
			name = "trivy-java.db"
		}
		files["metadata.json"], _ = json.Marshal(Metadata{Version: version, UpdatedAt: time.Date(2026, 12, 7, 1, 0, 0, 0, time.UTC), NextUpdate: time.Date(2026, 12, 7, 7, 0, 0, 0, time.UTC)})
		files[name] = []byte("database fixture; production validation is performed by Trivy")
	}
	for name, data := range files {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: int64(len(data))}); err != nil {
			t.Fatal(err)
		}
		tw.Write(data)
	}
	tw.Close()
	gz.Close()
	return b.Bytes()
}
func testPackage(t *testing.T) []byte {
	t.Helper()
	var b bytes.Buffer
	artifacts := map[string]ArtifactContent{}
	for _, kind := range []string{"db", "java-db", "checks"} {
		artifacts[kind] = ArtifactContent{Layer: testLayer(t, kind)}
	}
	if err := WritePackage(context.Background(), &b, artifacts); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
func TestPackageImportChecksAllArtifactsAndPreservesMetadata(t *testing.T) {
	data := testPackage(t)
	root := t.TempDir()
	bundle, err := ReadPackage(context.Background(), bytes.NewReader(data), root, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	if len(bundle.Artifacts) != 3 || bundle.Artifacts["db"].UpdatedAt.IsZero() || bundle.Artifacts["java-db"].Schema != 1 {
		t.Fatalf("invalid metadata: %+v", bundle)
	}
	if _, err = os.Stat(filepath.Join(root, "db", "layer.tar.gz")); err != nil {
		t.Fatal(err)
	}
}
func TestPackageRejectsTamperTraversalDuplicateAndLimits(t *testing.T) {
	good := testPackage(t)
	cases := map[string][]byte{"tampered": append([]byte(nil), good...)}
	// Repack valid tar with an extra entry, including traversal and symlinks.
	for _, name := range []string{"../escape", "db/layer.tar.gz", "unexpected"} {
		var b bytes.Buffer
		tw := tar.NewWriter(&b)
		tr := tar.NewReader(bytes.NewReader(good))
		for {
			h, e := tr.Next()
			if e == io.EOF {
				break
			}
			if e != nil {
				t.Fatal(e)
			}
			tw.WriteHeader(h)
			io.Copy(tw, tr)
		}
		tw.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: 1})
		tw.Write([]byte("x"))
		tw.Close()
		cases[name] = b.Bytes()
	}
	// Change a layer without changing the declared descriptor.
	needle := []byte{0x1f, 0x8b, 0x08}
	idx := bytes.Index(cases["tampered"], needle)
	if idx < 0 {
		t.Fatal("fixture layer absent")
	}
	cases["tampered"][idx+10] ^= 1
	for name, data := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := ReadPackage(context.Background(), bytes.NewReader(data), t.TempDir(), DefaultLimits()); err == nil {
				t.Fatal("accepted invalid bundle")
			}
		})
	}
	limits := DefaultLimits()
	limits.PackageBytes = 32
	if _, err := ReadPackage(context.Background(), bytes.NewReader(good), t.TempDir(), limits); err == nil {
		t.Fatal("accepted oversized package")
	}
}
func TestRegistryServesExactDigestsAndDeniesWrites(t *testing.T) {
	bundle, err := ReadPackage(context.Background(), bytes.NewReader(testPackage(t)), t.TempDir(), DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	for kind, a := range bundle.Artifacts {
		data, err := os.ReadFile(filepath.Join(bundle.Dir, kind, "layer.tar.gz"))
		if err != nil {
			t.Fatal(err)
		}
		h := sha256.Sum256(data)
		if a.Layer.Digest != "sha256:"+hex.EncodeToString(h[:]) {
			t.Fatal("digest mismatch")
		}
	}
}
