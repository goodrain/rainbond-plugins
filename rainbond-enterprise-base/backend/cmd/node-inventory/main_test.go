package main

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func TestReportOutputDoesNotModifyScannedRoots(t *testing.T) {
	root := t.TempDir()
	if outputOutsideRoots(filepath.Join(root, "report.json"), []nodeprobe.Root{{Path: root}}) {
		t.Fatal("report could overwrite scanned data")
	}
	if !outputOutsideRoots(filepath.Join(t.TempDir(), "report.json"), []nodeprobe.Root{{Path: root}}) {
		t.Fatal("separate report volume rejected")
	}
}

func TestReportWritesCompleteJSONAtomically(t *testing.T) {
	path := filepath.Join(t.TempDir(), "report.json")
	if err := writeReport(path, []byte(`{"version":1}`), false); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != `{"version":1}` {
		t.Fatal("incomplete report", err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("report permissions")
	}
}

func TestInventoryConfigAcceptsOnlyOneBoundedDocument(t *testing.T) {
	valid := `{"region":"rainbond","node":"node","nodeUid":"node-uid","roots":[{"kind":"cache","storageId":"store","path":"/cache/build"}]}`
	for _, input := range []struct {
		raw   string
		valid bool
	}{{valid, true}, {valid + ` {}`, false}, {`{"unknown":true}`, false}, {`null`, false}} {
		config, err := decodeInventoryConfig([]byte(input.raw))
		if (err == nil) != input.valid {
			t.Fatalf("unexpected config acceptance: %v", err)
		}
		if input.valid && config.NodeUID != "node-uid" {
			t.Fatal("lost observed node identity")
		}
	}
}

func TestInventoryConfigUsesExplicitEnvironmentWithoutFileFallback(t *testing.T) {
	encoded := base64.StdEncoding.EncodeToString([]byte(`{"region":"rainbond","node":"node","nodeUid":"uid","roots":[]}`))
	config, err := loadInventoryConfig("", encoded)
	if err != nil || config.NodeUID != "uid" {
		t.Fatal(config, err)
	}
	path := filepath.Join(t.TempDir(), "config.json")
	os.WriteFile(path, []byte(`{"region":"rainbond"}`), 0600)
	if _, err := loadInventoryConfig(path, encoded); err == nil {
		t.Fatal("ambiguous config sources accepted")
	}
	if _, err := loadInventoryConfig("", "bad-base64"); err == nil {
		t.Fatal("invalid environment silently ignored")
	}
	if _, err := loadInventoryConfig("", strings.Repeat("a", 100000)); err == nil {
		t.Fatal("unbounded config accepted")
	}
}

func TestSharedReportAllowsReaderGroupWithoutWorldAccess(t *testing.T) {
	path := filepath.Join(t.TempDir(), "inventory", "report.json")
	if err := writeReport(path, []byte(`{}`), true); err != nil {
		t.Fatal(err)
	}
	file, _ := os.Stat(path)
	dir, _ := os.Stat(filepath.Dir(path))
	if file.Mode().Perm() != 0640 || dir.Mode().Perm() != 0750 {
		t.Fatal("shared report unreadable or world accessible", file.Mode(), dir.Mode())
	}
}

func TestInventoryStdoutDoesNotCreateAFile(t *testing.T) {
	var output bytes.Buffer
	if err := emitInventoryReport("-", []byte(`{"version":1}`), false, &output); err != nil {
		t.Fatal(err)
	}
	if output.String() != `{"version":1}`+"\n" {
		t.Fatal("unexpected output framing")
	}
}
