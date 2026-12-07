//go:build linux || darwin

package registry

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStorageUsageRequiresConfiguredRegistryLayout(t *testing.T) {
	c := &Collector{}
	if got := c.StorageUsage(); got.Status != "not_configured" || got.CapacityBytes != nil {
		t.Fatalf("unmounted storage reported container capacity: %+v", got)
	}
	root := t.TempDir()
	c.storageRoot = root
	if got := c.StorageUsage(); got.Status != "unavailable" || got.CapacityBytes != nil {
		t.Fatalf("non-registry directory accepted: %+v", got)
	}
	for _, child := range []string{"repositories", "blobs"} {
		if err := os.Mkdir(filepath.Join(root, child), 0700); err != nil {
			t.Fatal(err)
		}
	}
	got := c.StorageUsage()
	if got.Status != "ready" || got.CapacityBytes == nil || *got.CapacityBytes == 0 || got.AvailableBytes == nil || got.UsedBytes == nil || got.ObservedAt.IsZero() {
		t.Fatalf("real filesystem observation absent: %+v", got)
	}
	if *got.UsedBytes > *got.CapacityBytes || *got.AvailableBytes > *got.CapacityBytes {
		t.Fatal("invalid measured counters")
	}
	// Do not traverse a layout directory that was replaced with a symlink.
	if err := os.Remove(filepath.Join(root, "blobs")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(root, "blobs")); err != nil {
		t.Fatal(err)
	}
	if got := c.StorageUsage(); got.Status != "unavailable" || got.CapacityBytes != nil {
		t.Fatal("symlink layout accepted")
	}
}

func TestStorageCounterSemantics(t *testing.T) {
	got, ok := storageCounters(100, 30, 20, 4096, 1000, 0)
	if !ok || *got.CapacityBytes != 409600 || *got.UsedBytes != 286720 || *got.AvailableBytes != 81920 || *got.FreeInodes != 0 {
		t.Fatalf("reserved blocks or full inodes misreported: %+v", got)
	}
	got, ok = storageCounters(100, 30, 20, 4096, 0, 0)
	if !ok || got.TotalInodes != nil || got.FreeInodes != nil {
		t.Fatal("unsupported inode accounting reported as empty/full")
	}
	for _, counts := range [][6]uint64{{100, 101, 20, 4096, 1, 0}, {100, 30, 31, 4096, 1, 0}, {100, 30, 20, 0, 1, 0}, {^uint64(0), 0, 0, 2, 1, 0}, {100, 30, 20, 4096, 1, 2}} {
		if _, ok := storageCounters(counts[0], counts[1], counts[2], counts[3], counts[4], counts[5]); ok {
			t.Fatalf("invalid counters accepted: %v", counts)
		}
	}
}
