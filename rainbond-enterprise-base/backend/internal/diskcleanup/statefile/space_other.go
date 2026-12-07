//go:build !linux && !darwin

package statefile

func availableBytes(string) (uint64, bool) { return 0, false }
