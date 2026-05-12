package clusterconfig

import (
	"context"
	"fmt"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

const (
	defaultClusterNamespace = "rbd-system"
	defaultClusterName      = "rainbondcluster"
)

var rainbondClusterGVR = schema.GroupVersionResource{
	Group:    "rainbond.io",
	Version:  "v1alpha1",
	Resource: "rainbondclusters",
}

type Service struct {
	dynamic dynamic.Interface
}

func NewService(dynamicClient dynamic.Interface) *Service {
	return &Service{dynamic: dynamicClient}
}

func (s *Service) GetImageHubConfig(ctx context.Context) (model.ImageHubConfig, error) {
	resource := s.dynamic.Resource(rainbondClusterGVR).Namespace(defaultClusterNamespace)

	obj, err := resource.Get(ctx, defaultClusterName, v1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			list, listErr := resource.List(ctx, v1.ListOptions{})
			if listErr != nil {
				return model.ImageHubConfig{}, listErr
			}
			if len(list.Items) == 0 {
				return model.ImageHubConfig{}, fmt.Errorf("rainbondcluster not found")
			}
			obj = &list.Items[0]
		} else {
			return model.ImageHubConfig{}, err
		}
	}

	imageHub, found, err := unstructured.NestedMap(obj.Object, "spec", "imageHub")
	if err != nil {
		return model.ImageHubConfig{}, err
	}
	if !found {
		return model.ImageHubConfig{}, nil
	}

	return model.ImageHubConfig{
		Domain:   stringValue(imageHub["domain"]),
		Username: stringValue(imageHub["username"]),
		Password: stringValue(imageHub["password"]),
	}, nil
}

func stringValue(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	default:
		return ""
	}
}
