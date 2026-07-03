package service

import (
	"context"
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"k8s.io/client-go/kubernetes/fake"
)

func TestK8sScanHistoryStoreUpsertsAndListsSnapshots(t *testing.T) {
	client := fake.NewSimpleClientset()
	store := NewK8sScanHistoryStore(client, "rbd-plugins", "rainbond-security-center-history", 20)

	first := model.ScanHistoryItem{
		ScanID:     "trivy-2026-07-01-0830",
		FinishedAt: "2026-07-01 08:30",
		Score:      67,
		Summary:    model.SeveritySummary{Total: 2, Critical: 1, High: 1},
		Status:     "已完成",
	}
	updated := first
	updated.Score = 68
	updated.Summary = model.SeveritySummary{Total: 3, Critical: 1, High: 2}
	second := model.ScanHistoryItem{
		ScanID:     "trivy-2026-07-01-0900",
		FinishedAt: "2026-07-01 09:00",
		Score:      72,
		Summary:    model.SeveritySummary{Total: 1, Low: 1},
		Status:     "已完成",
	}

	if err := store.Upsert(context.Background(), first); err != nil {
		t.Fatalf("upsert first snapshot: %v", err)
	}
	if err := store.Upsert(context.Background(), updated); err != nil {
		t.Fatalf("upsert updated snapshot: %v", err)
	}
	if err := store.Upsert(context.Background(), second); err != nil {
		t.Fatalf("upsert second snapshot: %v", err)
	}

	items, err := store.List(context.Background())
	if err != nil {
		t.Fatalf("list snapshots: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected two unique snapshots, got %+v", items)
	}
	if items[0].ScanID != second.ScanID || items[1].ScanID != first.ScanID {
		t.Fatalf("expected snapshots sorted by finished time desc, got %+v", items)
	}
	if items[1].Score != 68 || items[1].Summary.Total != 3 {
		t.Fatalf("expected duplicate scan id to be updated, got %+v", items[1])
	}
}
