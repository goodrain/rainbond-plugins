package cleanup

import (
	"path/filepath"
	"testing"
)

func TestQueueRestartDistinguishesScanFromDeletionInterruption(t *testing.T) {
	e := setup(t)
	path := filepath.Join(t.TempDir(), "jobs.json")
	q, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	q.state.Jobs["scan"] = Job{ID: "scan", Cluster: "prod", Kind: "scan", State: "running"}
	q.state.Jobs["execute"] = Job{ID: "execute", Cluster: "prod", Kind: "execute", State: "running"}
	q.state.Jobs["legacy"] = Job{ID: "legacy", Cluster: "prod", Kind: "scan", State: "failed", ErrorCode: "INTERRUPTED_VERIFY_SOURCE"}
	if err := q.persist(q.state); err != nil {
		t.Fatal(err)
	}
	restored, err := NewQueue(e, path)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"scan", "legacy", "execute"} {
		job, err := restored.Get("prod", id)
		if err != nil {
			t.Fatal(err)
		}
		expected := "INTERRUPTED_SCAN"
		if id == "execute" {
			expected = "INTERRUPTED_VERIFY_SOURCE"
		}
		if job.State != "failed" || job.ErrorCode != expected {
			t.Fatalf("%s: state=%s code=%s", id, job.State, job.ErrorCode)
		}
	}
}
