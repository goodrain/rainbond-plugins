package cleanup

import "time"

// TargetStorageMeasurement records counters on the actual target mount.
type TargetStorageMeasurement struct {
	RootDevice     uint64    `json:"rootDevice"`
	RootInode      uint64    `json:"rootInode"`
	TotalBytes     uint64    `json:"totalBytes"`
	FreeBytes      uint64    `json:"freeBytes"`
	AvailableBytes uint64    `json:"availableBytes"`
	TotalInodes    uint64    `json:"totalInodes"`
	FreeInodes     uint64    `json:"freeInodes"`
	ObservedAt     time.Time `json:"observedAt"`
}

// TargetStorageChange is a per-operation observation, not an attributable
// reclaimed-byte estimate. Shared filesystems may have other concurrent writes.
type TargetStorageChange struct {
	StorageID string                   `json:"storageId"`
	NodeUID   string                   `json:"nodeUid"`
	Before    TargetStorageMeasurement `json:"before"`
	After     TargetStorageMeasurement `json:"after"`
}

func (change *TargetStorageChange) validFor(resource Resource) bool {
	if change == nil || resource.ManagedTarget == nil || change.StorageID != resource.ManagedTarget.StorageID || change.NodeUID != resource.ManagedTarget.NodeUID {
		return false
	}
	valid := func(m TargetStorageMeasurement) bool {
		return m.RootInode != 0 && m.TotalBytes > 0 && m.FreeBytes <= m.TotalBytes && m.AvailableBytes <= m.FreeBytes && m.FreeInodes <= m.TotalInodes && !m.ObservedAt.IsZero()
	}
	return valid(change.Before) && valid(change.After) &&
		change.Before.RootDevice == change.After.RootDevice && change.Before.RootInode == change.After.RootInode &&
		!change.After.ObservedAt.Before(change.Before.ObservedAt)
}
