package k8s

import (
	"fmt"
	"os"
	"path/filepath"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

var Client *kubernetes.Clientset

// Initialize initializes the Kubernetes client
// kubeconfigPath: path to kubeconfig file, empty string will try in-cluster config or ~/.kube/config
func Initialize(kubeconfigPath string) error {
	var kubeconfig *rest.Config
	var err error

	// Try to use the provided kubeconfig path
	if kubeconfigPath != "" {
		kubeconfig, err = clientcmd.BuildConfigFromFlags("", kubeconfigPath)
		if err != nil {
			return fmt.Errorf("failed to build config from kubeconfig: %w", err)
		}
	} else {
		// Try in-cluster config first
		kubeconfig, err = rest.InClusterConfig()
		if err != nil {
			// If not in cluster, try default kubeconfig location
			homeDir, err := os.UserHomeDir()
			if err != nil {
				return fmt.Errorf("failed to get user home directory: %w", err)
			}

			kubeconfigPath := filepath.Join(homeDir, ".kube", "config")
			if _, err := os.Stat(kubeconfigPath); err == nil {
				kubeconfig, err = clientcmd.BuildConfigFromFlags("", kubeconfigPath)
				if err != nil {
					return fmt.Errorf("failed to build config from default kubeconfig: %w", err)
				}
			} else {
				return fmt.Errorf("no kubeconfig found: %w", err)
			}
		}
	}

	Client, err = kubernetes.NewForConfig(kubeconfig)
	if err != nil {
		return fmt.Errorf("failed to create kubernetes client: %w", err)
	}

	return nil
}

// GetClient returns the kubernetes client instance
func GetClient() *kubernetes.Clientset {
	return Client
}
