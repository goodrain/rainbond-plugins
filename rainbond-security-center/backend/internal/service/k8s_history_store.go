package service

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const scanHistoryDataKey = "history.json"

type K8sScanHistoryStore struct {
	client    kubernetes.Interface
	namespace string
	name      string
	limit     int
}

func NewK8sScanHistoryStore(client kubernetes.Interface, namespace, name string, limit int) *K8sScanHistoryStore {
	if limit <= 0 {
		limit = 20
	}
	return &K8sScanHistoryStore{
		client:    client,
		namespace: namespace,
		name:      name,
		limit:     limit,
	}
}

func (s *K8sScanHistoryStore) Upsert(ctx context.Context, item model.ScanHistoryItem) error {
	if item.ScanID == "" {
		return nil
	}
	configMap, err := s.getOrCreate(ctx)
	if err != nil {
		return err
	}
	items, err := decodeScanHistory(configMap.Data[scanHistoryDataKey])
	if err != nil {
		return err
	}
	byID := make(map[string]model.ScanHistoryItem, len(items)+1)
	for _, existing := range items {
		if existing.ScanID != "" {
			byID[existing.ScanID] = existing
		}
	}
	byID[item.ScanID] = item
	items = make([]model.ScanHistoryItem, 0, len(byID))
	for _, existing := range byID {
		items = append(items, existing)
	}
	sortScanHistory(items)
	if len(items) > s.limit {
		items = items[:s.limit]
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return fmt.Errorf("encode scan history: %w", err)
	}
	if configMap.Data == nil {
		configMap.Data = make(map[string]string)
	}
	configMap.Data[scanHistoryDataKey] = string(raw)
	_, err = s.client.CoreV1().ConfigMaps(s.namespace).Update(ctx, configMap, metav1.UpdateOptions{})
	if err != nil {
		return fmt.Errorf("update scan history configmap: %w", err)
	}
	return nil
}

func (s *K8sScanHistoryStore) List(ctx context.Context) ([]model.ScanHistoryItem, error) {
	configMap, err := s.client.CoreV1().ConfigMaps(s.namespace).Get(ctx, s.name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return []model.ScanHistoryItem{}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get scan history configmap: %w", err)
	}
	items, err := decodeScanHistory(configMap.Data[scanHistoryDataKey])
	if err != nil {
		return nil, err
	}
	sortScanHistory(items)
	return items, nil
}

func (s *K8sScanHistoryStore) getOrCreate(ctx context.Context) (*corev1.ConfigMap, error) {
	configMap, err := s.client.CoreV1().ConfigMaps(s.namespace).Get(ctx, s.name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		created, createErr := s.client.CoreV1().ConfigMaps(s.namespace).Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: s.name, Namespace: s.namespace},
			Data:       map[string]string{scanHistoryDataKey: "[]"},
		}, metav1.CreateOptions{})
		if createErr != nil {
			return nil, fmt.Errorf("create scan history configmap: %w", createErr)
		}
		return created, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get scan history configmap: %w", err)
	}
	return configMap, nil
}

func decodeScanHistory(raw string) ([]model.ScanHistoryItem, error) {
	if raw == "" {
		return []model.ScanHistoryItem{}, nil
	}
	var items []model.ScanHistoryItem
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return nil, fmt.Errorf("decode scan history: %w", err)
	}
	return items, nil
}
