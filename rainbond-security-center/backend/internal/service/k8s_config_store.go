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

const securityConfigDataKey = "config.json"

type K8sSecurityConfigStore struct {
	client    kubernetes.Interface
	namespace string
	name      string
}

func NewK8sSecurityConfigStore(client kubernetes.Interface, namespace, name string) *K8sSecurityConfigStore {
	return &K8sSecurityConfigStore{
		client:    client,
		namespace: namespace,
		name:      name,
	}
}

func (s *K8sSecurityConfigStore) Get(ctx context.Context) (model.SecurityConfig, error) {
	configMap, err := s.client.CoreV1().ConfigMaps(s.namespace).Get(ctx, s.name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return defaultSecurityConfig(), nil
	}
	if err != nil {
		return model.SecurityConfig{}, fmt.Errorf("get security config configmap: %w", err)
	}
	return decodeSecurityConfig(configMap.Data[securityConfigDataKey])
}

func (s *K8sSecurityConfigStore) Update(ctx context.Context, config model.SecurityConfig) (model.SecurityConfig, error) {
	configMap, err := s.getOrCreate(ctx)
	if err != nil {
		return model.SecurityConfig{}, err
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return model.SecurityConfig{}, fmt.Errorf("encode security config: %w", err)
	}
	if configMap.Data == nil {
		configMap.Data = make(map[string]string)
	}
	configMap.Data[securityConfigDataKey] = string(raw)
	if _, err := s.client.CoreV1().ConfigMaps(s.namespace).Update(ctx, configMap, metav1.UpdateOptions{}); err != nil {
		return model.SecurityConfig{}, fmt.Errorf("update security config configmap: %w", err)
	}
	return config, nil
}

func (s *K8sSecurityConfigStore) getOrCreate(ctx context.Context) (*corev1.ConfigMap, error) {
	configMap, err := s.client.CoreV1().ConfigMaps(s.namespace).Get(ctx, s.name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		raw, marshalErr := json.Marshal(defaultSecurityConfig())
		if marshalErr != nil {
			return nil, fmt.Errorf("encode default security config: %w", marshalErr)
		}
		created, createErr := s.client.CoreV1().ConfigMaps(s.namespace).Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: s.name, Namespace: s.namespace},
			Data:       map[string]string{securityConfigDataKey: string(raw)},
		}, metav1.CreateOptions{})
		if createErr != nil {
			return nil, fmt.Errorf("create security config configmap: %w", createErr)
		}
		return created, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get security config configmap: %w", err)
	}
	return configMap, nil
}

func decodeSecurityConfig(raw string) (model.SecurityConfig, error) {
	if raw == "" {
		return defaultSecurityConfig(), nil
	}
	var config model.SecurityConfig
	if err := json.Unmarshal([]byte(raw), &config); err != nil {
		return model.SecurityConfig{}, fmt.Errorf("decode security config: %w", err)
	}
	return config, nil
}
