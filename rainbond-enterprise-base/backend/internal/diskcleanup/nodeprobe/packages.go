package nodeprobe

import (
	"context"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

var packageIdentity = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

// collectPackages only measures metadata in operator-supplied mounted roots.
// These objects are not generic cache entries. A ManagedTarget only captures
// their immutable physical identity; references must still be established
// before the protected resource can become selectable.
func collectPackages(ctx context.Context, config Config, root Root, at time.Time) ([]cleanup.Resource, cleanup.SourceReport) {
	report := cleanup.SourceReport{Source: rootSources[root.Kind], Category: "uploads", Status: "unavailable", Reason: "managed_root_unavailable", ObservedAt: at}
	rows := []cleanup.Resource{}
	before, err := os.Lstat(root.Path)
	if err != nil || !before.IsDir() {
		return rows, report
	}
	handle, err := os.OpenRoot(root.Path)
	if err != nil {
		return rows, report
	}
	defer handle.Close()
	opened, err := handle.Stat(".")
	if err != nil || !os.SameFile(before, opened) {
		return rows, report
	}
	report.Status, report.Reason = "ready", ""
	partial := func() { report.Status, report.Reason = "partial", "managed_root_partial" }
	visited := 0
	var entries []string
	err = fs.WalkDir(handle.FS(), ".", func(path string, entry fs.DirEntry, walkErr error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		visited++
		if visited > 30000 {
			partial()
			return fs.SkipAll
		}
		if walkErr != nil {
			partial()
			return fs.SkipDir
		}
		if path == "." {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 || !entry.IsDir() {
			partial()
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		parts := strings.Split(path, "/")
		valid := true
		for i, part := range parts {
			if root.Kind == "upload_components" && i == 1 {
				valid = valid && part == "events"
			} else {
				valid = valid && packageIdentity.MatchString(part)
			}
		}
		if !valid {
			partial()
			return fs.SkipDir
		}
		depth := 1
		if root.Kind == "upload_components" {
			depth = 3
		}
		if len(parts) == depth {
			entries = append(entries, path)
			return fs.SkipDir
		}
		return nil
	})
	if err != nil {
		partial()
	}
	for _, entry := range entries {
		if ctx.Err() != nil {
			partial()
			break
		}
		beforeFingerprint, beforeErr := managedFingerprint(ctx, handle, entry)
		size, complete, modified := measure(ctx, handle.FS(), entry)
		// Enumeration is complete even when an individual package cannot be
		// measured safely. That row has no deletion target and remains protected;
		// it must not invalidate other independently verified package entries.
		if !complete && ctx.Err() != nil {
			partial()
		}
		event := entry
		if root.Kind == "upload_components" {
			event = strings.Split(entry, "/")[2]
		}
		artifact, valid := cleanup.UploadEventArtifactID(config.Region, event)
		if !valid {
			partial()
			continue
		}
		var target *cleanup.ManagedTarget
		if complete {
			fingerprint, targetErr := managedFingerprint(ctx, handle, entry)
			if targetErr == nil && beforeErr == nil && fingerprint == beforeFingerprint {
				target = &cleanup.ManagedTarget{NodeUID: config.NodeUID, StorageID: root.StorageID, Entry: entry, Fingerprint: fingerprint}
			}
		}
		rows = append(rows, cleanup.Resource{ManagedTarget: target, ID: resourceID(config.Region+"/"+config.NodeUID+"/"+root.StorageID, root.Kind, entry), ArtifactID: artifact, Cluster: config.Region, Category: "uploads", ResourceType: "node_upload_package", Node: config.Node, NodeUID: config.NodeUID, Name: entry, Path: filepath.Join(root.Path, entry), Owner: root.StorageID, Source: report.Source, SizeBytes: size, SizeKnown: &complete, LastModified: modified, ObservedAt: &at, Observed: true, UsageStatus: "unknown", Protection: "reference_unknown", Decision: "protected"})
	}
	after, err := os.Lstat(root.Path)
	if err != nil || !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
		partial()
	}
	count := len(rows)
	report.Count = &count
	return rows, report
}
