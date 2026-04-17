package service

import (
	"context"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	"github.com/goodrain/rainbond-vm/backend/internal/model"
	apiextensionsclient "k8s.io/apiextensions-apiserver/pkg/client/clientset/clientset"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
)

// InstallStatusService reads cluster readiness for the plugin-managed resources.
type InstallStatusService struct {
	crdClient     apiextensionsclient.Interface
	dynamicClient dynamic.Interface
}

// NewInstallStatusService creates a new install status service.
func NewInstallStatusService(crdClient apiextensionsclient.Interface, dynamicClient dynamic.Interface) *InstallStatusService {
	return &InstallStatusService{
		crdClient:     crdClient,
		dynamicClient: dynamicClient,
	}
}

// Get returns whether the required CRDs and CRs exist.
func (s *InstallStatusService) Get(ctx context.Context) (model.InstallStatusResponse, error) {
	status := model.InstallStatusResponse{}

	var err error
	status.KubeVirtCRDReady, err = s.crdExists(ctx, config.KubeVirtCRDName)
	if err != nil {
		return model.InstallStatusResponse{}, err
	}
	if status.KubeVirtCRDReady {
		status.KubeVirtCRExists, err = s.kubeVirtExists(ctx)
		if err != nil {
			return model.InstallStatusResponse{}, err
		}
	}

	status.CDICRDReady, err = s.crdExists(ctx, config.CDICRDName)
	if err != nil {
		return model.InstallStatusResponse{}, err
	}
	if status.CDICRDReady {
		status.CDICRExists, err = s.cdiExists(ctx)
		if err != nil {
			return model.InstallStatusResponse{}, err
		}
	}

	return status, nil
}

func (s *InstallStatusService) crdExists(ctx context.Context, name string) (bool, error) {
	if s.crdClient == nil {
		return false, nil
	}
	_, err := s.crdClient.ApiextensionsV1().CustomResourceDefinitions().Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return false, nil
	}
	return err == nil, err
}

func (s *InstallStatusService) kubeVirtExists(ctx context.Context) (bool, error) {
	if s.dynamicClient == nil {
		return false, nil
	}
	_, err := s.dynamicClient.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace).Get(ctx, config.KubeVirtName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return false, nil
	}
	return err == nil, err
}

func (s *InstallStatusService) cdiExists(ctx context.Context) (bool, error) {
	if s.dynamicClient == nil {
		return false, nil
	}
	_, err := s.dynamicClient.Resource(config.CDIGVR).Get(ctx, config.CDIName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return false, nil
	}
	return err == nil, err
}
