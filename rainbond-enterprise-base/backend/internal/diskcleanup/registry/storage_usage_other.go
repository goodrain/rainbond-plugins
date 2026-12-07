//go:build !linux && !darwin

package registry

import (
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"os"
)

func measureFilesystem(_ *os.File) (cleanup.StorageObservation, bool) {
	return cleanup.StorageObservation{}, false
}
