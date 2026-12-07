package cleanup

// ItemResult is an adapter receipt, not a disk-space estimate. Missing receipts
// stay unknown, including timeouts that may have completed at the source.
type ItemResult struct {
	StorageChange *TargetStorageChange `json:"storageChange,omitempty"`
	ResourceID    string               `json:"resourceId"`
	Name          string               `json:"name,omitempty"`
	State         string               `json:"state"`
	ErrorCode     string               `json:"errorCode,omitempty"`
}
type DeleteResult struct {
	Items              []ItemResult
	ReleasedReferences []string
}

func deletionConfirmed(state string) bool { return state == "deleted" || state == "pending_gc" }

func (t *Task) applyResult(plan Plan, result DeleteResult, sourceErr error) ([]string, []string) {
	selected := map[string]Resource{}
	for _, item := range plan.Items {
		selected[item.ID] = item
	}
	receipts := map[string]ItemResult{}
	invalid := false
	for _, receipt := range result.Items {
		if _, ok := selected[receipt.ResourceID]; !ok {
			invalid = true
		}
		if _, duplicate := receipts[receipt.ResourceID]; duplicate {
			invalid = true
		}
		switch receipt.State {
		case "deleted", "pending_gc", "failed", "unknown":
		default:
			invalid = true
		}
		// Error details are not trusted to be safe for browser/audit output.
		if receipt.State == "failed" || receipt.State == "unknown" {
			receipt.ErrorCode = "SOURCE_ERROR"
		} else {
			receipt.ErrorCode = ""
		}
		if receipt.State != "deleted" || !receipt.StorageChange.validFor(selected[receipt.ResourceID]) {
			receipt.StorageChange = nil
		}
		receipts[receipt.ResourceID] = receipt
	}
	allowedOwners := map[string]bool{}
	for _, owner := range plan.Actions {
		allowedOwners[owner.Key] = true
	}
	released := map[string]bool{}
	for _, key := range result.ReleasedReferences {
		if !allowedOwners[key] || released[key] {
			invalid = true
		}
		released[key] = true
		for _, item := range plan.Items {
			for _, owner := range item.Actions {
				if owner.Key == key && !deletionConfirmed(receipts[item.ID].State) {
					invalid = true
				}
			}
		}
	}
	if invalid {
		receipts = map[string]ItemResult{}
		released = map[string]bool{}
	}
	t.Items = []ItemResult{}
	removed := []string{}
	unknown, failed, pending := false, false, false
	for _, item := range plan.Items {
		receipt, ok := receipts[item.ID]
		if !ok {
			receipt = ItemResult{ResourceID: item.ID, State: "unknown", ErrorCode: "MISSING_RECEIPT"}
		}
		receipt.Name = item.Name
		t.Items = append(t.Items, receipt)
		switch receipt.State {
		case "deleted", "pending_gc":
			removed = append(removed, item.ID)
			t.Count++
			t.SizeBytes += item.SizeBytes // Backward-compatible logical bytes only.
			pending = pending || receipt.State == "pending_gc"
		case "failed":
			failed = true
		default:
			unknown = true
		}
	}
	confirmedOwners := map[string]bool{}
	for _, item := range plan.Items {
		if deletionConfirmed(receipts[item.ID].State) {
			for _, owner := range item.Actions {
				confirmedOwners[owner.Key] = true
			}
		}
	}
	t.LogicalBytes = t.SizeBytes
	t.ReclaimedBytes = nil // Only an independent physical measurement can populate this.
	t.State = "succeeded"
	switch {
	case unknown || sourceErr != nil || len(released) != len(confirmedOwners):
		t.State = "needs_verification"
	case failed && t.Count > 0:
		t.State = "partial"
	case failed:
		t.State = "failed"
	case pending:
		t.State = "awaiting_gc"
	}
	if t.State != "succeeded" {
		t.Error = "inspect per-item receipts and verify source before retry"
	}
	releasedKeys := []string{}
	for _, owner := range plan.Actions {
		if released[owner.Key] {
			releasedKeys = append(releasedKeys, owner.Key)
		}
	}
	return removed, releasedKeys
}
