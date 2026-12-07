package database

import (
	"context"
	"errors"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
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

func TestOptionalInstallationConfigForbiddenUsesTrustedDefaultsAndEnv(t *testing.T) {
	for _, denied := range []bool{true, false} {
		c := fake.NewSimpleClientset()
		c.PrependReactor("get", "configmaps", func(ktesting.Action) (bool, runtime.Object, error) {
			if denied {
				return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "configmaps"}, InstallationConfigMap, errors.New("not granted"))
			}
			return true, nil, errors.New("API unavailable")
		})
		cfg, err := LoadInstallation(context.Background(), c, "target", func(k string) string {
			if k == "DATABASE_PACKAGE_DOWNLOAD_URL" {
				return "https://example.invalid/official"
			}
			return ""
		})
		if !denied {
			if err == nil {
				t.Fatal("API failure hidden")
			}
			continue
		}
		if err != nil || cfg.EnterpriseID != "" || cfg.ConsoleURL != "http://rbd-app-ui.rbd-system.svc.cluster.local:7070" || cfg.DownloadURL != "https://example.invalid/official" || cfg.TrivyNamespace != "target" {
			t.Fatalf("untrusted fallback %+v %v", cfg, err)
		}
	}
}
