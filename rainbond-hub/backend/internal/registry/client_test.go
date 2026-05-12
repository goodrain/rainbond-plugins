package registry

import "testing"

func TestRegistryBaseURLRewritesGoodrainAliasToClusterServiceFQDN(t *testing.T) {
	t.Setenv("RBD_NAMESPACE", "rbd-system")

	got := registryBaseURL("goodrain.me")
	want := "http://rbd-hub.rbd-system.svc.cluster.local:5000"
	if got != want {
		t.Fatalf("registryBaseURL(goodrain.me)=%q, want %q", got, want)
	}
}

func TestRegistryBaseURLHonorsExplicitServiceURLOverride(t *testing.T) {
	t.Setenv("RBD_HUB_SERVICE_URL", "http://rbd-hub.custom-ns.svc.cluster.local:5000")

	got := registryBaseURL("goodrain.me")
	want := "http://rbd-hub.custom-ns.svc.cluster.local:5000"
	if got != want {
		t.Fatalf("registryBaseURL(goodrain.me)=%q, want %q", got, want)
	}
}

func TestRegistryBaseURLKeepsExplicitRegistryDomain(t *testing.T) {
	got := registryBaseURL("registry.example.com:5000")
	want := "http://registry.example.com:5000"
	if got != want {
		t.Fatalf("registryBaseURL(registry.example.com:5000)=%q, want %q", got, want)
	}
}
