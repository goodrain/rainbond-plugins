//go:build linux

package registry

import (
	"os"
	"syscall"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func measureFilesystem(directory *os.File) (cleanup.StorageObservation, bool) {
	var stat syscall.Statfs_t
	// Measure the opened directory, so a path replacement cannot switch the
	// observation to another mount between layout validation and measurement.
	if err := syscall.Fstatfs(int(directory.Fd()), &stat); err != nil || stat.Bsize <= 0 {
		return cleanup.StorageObservation{}, false
	}
	blockSize := stat.Frsize
	if blockSize <= 0 {
		blockSize = stat.Bsize
	}
	return storageCounters(uint64(stat.Blocks), uint64(stat.Bfree), uint64(stat.Bavail), uint64(blockSize), uint64(stat.Files), uint64(stat.Ffree))
}
