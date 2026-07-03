package service

import (
	"context"
	"sort"
	"sync"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
)

type ScanHistoryStore interface {
	Upsert(context.Context, model.ScanHistoryItem) error
	List(context.Context) ([]model.ScanHistoryItem, error)
}

type MemoryScanHistoryStore struct {
	mu    sync.Mutex
	limit int
	items map[string]model.ScanHistoryItem
}

func NewMemoryScanHistoryStore(limit int) *MemoryScanHistoryStore {
	if limit <= 0 {
		limit = 20
	}
	return &MemoryScanHistoryStore{
		limit: limit,
		items: make(map[string]model.ScanHistoryItem),
	}
}

func (s *MemoryScanHistoryStore) Upsert(ctx context.Context, item model.ScanHistoryItem) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}
	if item.ScanID == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items[item.ScanID] = item
	s.trimLocked()
	return nil
}

func (s *MemoryScanHistoryStore) List(ctx context.Context) ([]model.ScanHistoryItem, error) {
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	default:
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	items := make([]model.ScanHistoryItem, 0, len(s.items))
	for _, item := range s.items {
		items = append(items, item)
	}
	sortScanHistory(items)
	return items, nil
}

func (s *MemoryScanHistoryStore) trimLocked() {
	if len(s.items) <= s.limit {
		return
	}
	items := make([]model.ScanHistoryItem, 0, len(s.items))
	for _, item := range s.items {
		items = append(items, item)
	}
	sortScanHistory(items)
	for _, item := range items[s.limit:] {
		delete(s.items, item.ScanID)
	}
}

func sortScanHistory(items []model.ScanHistoryItem) {
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].FinishedAt > items[j].FinishedAt
	})
}
