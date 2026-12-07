package registry

import (
	"os"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// StorageUsage never falls back to the plugin's own filesystem. A caller must
// mount the registry v2 directory explicitly; capacity includes other occupants
// of that filesystem and is not the exclusive size of registry artifacts.
func (c *Collector) StorageUsage() cleanup.StorageObservation {
	result := cleanup.StorageObservation{Status: "not_configured", Reason: "registry_storage_mount_required", ObservedAt: time.Now().UTC()}
	if c.storageRoot == "" {
		return result
	}
	result.Status, result.Reason = "unavailable", "registry_storage_unavailable"
	root, err := os.OpenRoot(c.storageRoot)
	if err != nil {
		return result
	}
	defer root.Close()
	for _, child := range []string{"repositories", "blobs"} {
		info, err := root.Lstat(child)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return result
		}
	}
	directory, err := root.Open(".")
	if err != nil {
		return result
	}
	defer directory.Close()
	measured, ok := measureFilesystem(directory)
	if !ok {
		return result
	}
	measured.Status, measured.ObservedAt = "ready", result.ObservedAt
	return measured
}

func storageCounters(blocks, free, available, blockSize, inodes, freeInodes uint64) (cleanup.StorageObservation, bool) {
	result := cleanup.StorageObservation{}
	if blockSize == 0 || blocks == 0 || free > blocks || available > free || blocks > ^uint64(0)/blockSize || freeInodes > inodes {
		return result, false
	}
	capacity, used, usable := blocks*blockSize, (blocks-free)*blockSize, available*blockSize
	result.CapacityBytes, result.UsedBytes, result.AvailableBytes = &capacity, &used, &usable
	if inodes > 0 {
		result.TotalInodes, result.FreeInodes = &inodes, &freeInodes
	}
	return result, true
}
