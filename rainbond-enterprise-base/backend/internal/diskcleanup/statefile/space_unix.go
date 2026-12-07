//go:build linux || darwin

package statefile

import "syscall"

func availableBytes(path string) (uint64, bool) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil || stat.Bsize <= 0 {
		return 0, false
	}
	if stat.Files > 0 && stat.Ffree < 4 {
		return 0, false
	}
	block := uint64(stat.Bsize)
	if uint64(stat.Bavail) > ^uint64(0)/block {
		return 0, false
	}
	return uint64(stat.Bavail) * block, true
}
