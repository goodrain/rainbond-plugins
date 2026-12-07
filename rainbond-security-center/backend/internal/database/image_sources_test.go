package database

import (
	"reflect"
	"sigs.k8s.io/yaml"
	"testing"
)

func TestImageReadDefaultUsesRegistryAndPreservesExplicitSources(t *testing.T) {
	for _, tc := range []struct {
		name, config string
		want         interface{}
	}{
		{"missing", "scan:\n  parallel: 2\n", []interface{}{"remote", "docker", "containerd", "podman"}},
		{"null", "image:\n  source: null\n", []interface{}{"remote", "docker", "containerd", "podman"}},
		{"yaml-local-only", "image:\n  source: [containerd]\n", []interface{}{"containerd"}},
		{"json-local-only", `{"image":{"source":["containerd"]}}`, []interface{}{"containerd"}},
		{"explicit-empty", "image:\n  source: []\n", []interface{}{}},
		{"explicit-order", "image:\n  source: [podman, remote]\n", []interface{}{"podman", "remote"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newClusterFixture(t)
			old := f.old(t)
			old.Trivy["trivy.configFile"] = &tc.config
			next, err := f.a.activationSettings(old, f.bundle, "/home/scanner/.cache/trivy/managed/slot-a", prepareDatabaseScript)
			if err != nil {
				t.Fatal(err)
			}
			var cfg map[string]interface{}
			if err = yaml.Unmarshal([]byte(*next.Trivy["trivy.configFile"]), &cfg); err != nil {
				t.Fatal(err)
			}
			image, _ := cfg["image"].(map[string]interface{})
			if !reflect.DeepEqual(image["source"], tc.want) {
				t.Fatalf("source policy changed: got %#v want %#v", image["source"], tc.want)
			}
			if tc.name == "missing" {
				scan := cfg["scan"].(map[string]interface{})
				if scan["parallel"] != float64(2) {
					t.Fatal("unrelated config lost")
				}
			}
		})
	}
}
func TestImageReadDefaultDoesNotReplaceMalformedImageConfiguration(t *testing.T) {
	f := newClusterFixture(t)
	old := f.old(t)
	bad := "image: local-only\n"
	old.Trivy["trivy.configFile"] = &bad
	if _, err := f.a.activationSettings(old, f.bundle, "/cache", prepareDatabaseScript); err == nil {
		t.Fatal("malformed image policy silently replaced")
	}
}
