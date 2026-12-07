package kube

import (
	"sort"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// deduplicateUploadPackages collapses identical observations of a shared
// package volume to one executable row. Conflicting fingerprints remain
// visible but protected so a later fresh scan can reconcile them.
func deduplicateUploadPackages(rows []cleanup.Resource) []cleanup.Resource {
	groups := map[string][]int{}
	for index := range rows {
		row := &rows[index]
		if row.Category != "uploads" || row.ResourceType != "node_upload_package" || row.ManagedTarget == nil {
			continue
		}
		key := row.ManagedTarget.StorageID + "\x00" + row.ManagedTarget.Entry
		groups[key] = append(groups[key], index)
	}
	drop := map[int]bool{}
	for _, indexes := range groups {
		if len(indexes) < 2 {
			continue
		}
		sort.Slice(indexes, func(i, j int) bool {
			left, right := rows[indexes[i]], rows[indexes[j]]
			return left.NodeUID+"\x00"+left.ID < right.NodeUID+"\x00"+right.ID
		})
		fingerprint := rows[indexes[0]].ManagedTarget.Fingerprint
		consistent := true
		for _, index := range indexes[1:] {
			if rows[index].ManagedTarget.Fingerprint != fingerprint || rows[index].SizeKnown == nil || rows[indexes[0]].SizeKnown == nil || *rows[index].SizeKnown != *rows[indexes[0]].SizeKnown || rows[index].SizeBytes != rows[indexes[0]].SizeBytes {
				consistent = false
				break
			}
		}
		if !consistent {
			for _, index := range indexes {
				rows[index].Protection = "inventory_conflict"
				rows[index].Decision = "protected"
				rows[index].Reason = "inventory_conflict"
			}
			continue
		}
		for _, index := range indexes[1:] {
			drop[index] = true
		}
	}
	result := make([]cleanup.Resource, 0, len(rows)-len(drop))
	for index := range rows {
		if !drop[index] {
			result = append(result, rows[index])
		}
	}
	return result
}
