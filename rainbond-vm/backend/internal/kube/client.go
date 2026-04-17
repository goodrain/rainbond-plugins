package kube

import (
	apiextensionsclient "k8s.io/apiextensions-apiserver/pkg/client/clientset/clientset"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// Clients bundles the Kubernetes clients used by the plugin backend.
type Clients struct {
	Config     *rest.Config
	Kubernetes kubernetes.Interface
	Dynamic    dynamic.Interface
	CRD        apiextensionsclient.Interface
}

// NewRestConfig returns a Kubernetes rest.Config from kubeconfig or in-cluster config.
func NewRestConfig(kubeconfig string) (*rest.Config, error) {
	if kubeconfig != "" {
		return clientcmd.BuildConfigFromFlags("", kubeconfig)
	}
	return rest.InClusterConfig()
}

// NewClients constructs all Kubernetes clients used by the plugin.
func NewClients(restConfig *rest.Config) (*Clients, error) {
	kubeClient, err := kubernetes.NewForConfig(restConfig)
	if err != nil {
		return nil, err
	}
	dynamicClient, err := dynamic.NewForConfig(restConfig)
	if err != nil {
		return nil, err
	}
	crdClient, err := apiextensionsclient.NewForConfig(restConfig)
	if err != nil {
		return nil, err
	}

	return &Clients{
		Config:     restConfig,
		Kubernetes: kubeClient,
		Dynamic:    dynamicClient,
		CRD:        crdClient,
	}, nil
}
