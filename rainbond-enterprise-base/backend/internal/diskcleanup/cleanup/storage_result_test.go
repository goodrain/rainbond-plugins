package cleanup

import (
	"encoding/json"
	"testing"
	"time"
)

func TestTaskKeepsVerifiedTargetMeasurementsWithoutInventingReclaim(t *testing.T) {
	now := time.Now().UTC()
	before := TargetStorageMeasurement{RootDevice: 1, RootInode: 2, TotalBytes: 100, FreeBytes: 30, AvailableBytes: 20, TotalInodes: 100, FreeInodes: 10, ObservedAt: now}
	after := before
	after.AvailableBytes = 28
	after.FreeBytes = 38
	after.FreeInodes = 12
	after.ObservedAt = now.Add(time.Second)
	for _, scope := range []string{"store", "foreign", "changed_mount", "reverse_time", "invalid_counters"} {
		measurement := &TargetStorageChange{StorageID: "store", NodeUID: "node", Before: before, After: after}
		switch scope {
		case "foreign":
			measurement.StorageID = "foreign"
		case "changed_mount":
			measurement.After.RootInode++
		case "reverse_time":
			measurement.After.ObservedAt = now.Add(-time.Second)
		case "invalid_counters":
			measurement.After.AvailableBytes = 101
		}
		plan := Plan{Items: []Resource{{ID: "owned", Name: "cache", SizeBytes: 8, ManagedTarget: &ManagedTarget{StorageID: "store", NodeUID: "node"}}}}
		task := Task{}
		task.applyResult(plan, DeleteResult{Items: []ItemResult{{ResourceID: "owned", State: "deleted", StorageChange: measurement}}}, nil)
		raw, _ := json.Marshal(task)
		var restored Task
		if err := json.Unmarshal(raw, &restored); err != nil {
			t.Fatal(err)
		}
		if restored.ReclaimedBytes != nil || restored.Count != 1 {
			t.Fatal("fabricated physical reclaim", restored)
		}
		if scope == "store" {
			if restored.Items[0].StorageChange == nil || restored.Items[0].StorageChange.After.FreeInodes != 12 {
				t.Fatal("lost original counters")
			}
		} else if restored.Items[0].StorageChange != nil {
			t.Fatal("accepted a foreign storage measurement")
		}
	}
}
