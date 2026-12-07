package database

import (
	"context"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	"testing"
)

func TestInstallationUsesExternalConfigAndTargetNamespace(t *testing.T) {
	c := fake.NewSimpleClientset(&corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: InstallationConfigMap, Namespace: "backend"}, Data: map[string]string{"TRIVY_NAMESPACE": "scanner", "ENTERPRISE_ID": "installed-enterprise", "DATABASE_REGISTRY_HOST": "security.backend.svc:8080"}})
	cfg, err := LoadInstallation(context.Background(), c, "backend", func(k string) string {
		if k == "ENTERPRISE_ID" {
			return "explicit-enterprise"
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.EnterpriseID != "explicit-enterprise" || cfg.TrivyNamespace != "scanner" || cfg.ServerURL != "http://trivy-service.scanner:4954" || cfg.RegistryHost != "security.backend.svc:8080" {
		t.Fatal(cfg)
	}
	missing, err := LoadInstallation(context.Background(), fake.NewSimpleClientset(), "target", func(string) string { return "" })
	if err != nil || missing.EnterpriseID != "" || missing.RegistryHost != "" || missing.TrivyNamespace != "target" {
		t.Fatalf("scope must not be inferred from a visitor: %+v %v", missing, err)
	}
}
func TestBackendServiceDiscoveryAcceptsOnlyServiceRoots(t *testing.T) {
	for _, address := range []string{"security.rbd-plugins.svc.cluster.local:8080", "http://security.target.svc:8080/", "https://security.target.svc"} {
		if host, err := BackendRegistryHost(address); err != nil || host == "" {
			t.Fatal(address, err)
		}
	}
	for _, address := range []string{"http://user:credential@host", "http://host/proxy", "http://host?query=1", "file:///tmp/file", "http://"} {
		if _, err := BackendRegistryHost(address); err == nil {
			t.Fatal("accepted", address)
		}
	}
}
