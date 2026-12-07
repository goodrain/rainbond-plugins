package registry

import "testing"

func TestScanRootsPreserveParentsAndRejectIncompleteGraphs(t *testing.T) {
	a, b := digest("scan-parent"), digest("scan-child")
	parent := ManifestKey{Repository: "app", Digest: a}
	child := ManifestKey{Repository: "app", Digest: b}
	g := ManifestGraph{StorageID: "http://registry.invalid", Complete: true, Manifests: []ManifestNode{
		{Repository: "app", Digest: a, Children: []string{b}},
		{Repository: "app", Digest: b},
	}}
	roots, err := g.ScanRoots()
	if err != nil || !roots[parent] || roots[child] {
		t.Fatal("retained parent protection lost", roots, err)
	}
	g.Manifests = g.Manifests[:1]
	if _, err := g.ScanRoots(); err == nil {
		t.Fatal("missing child certified")
	}
	g.Manifests = []ManifestNode{{Repository: "app", Digest: a, Children: []string{a}}}
	if _, err := g.ScanRoots(); err == nil {
		t.Fatal("cycle certified")
	}
	g.Manifests = nil
	roots, err = g.ScanRoots()
	if err != nil || len(roots) != 0 {
		t.Fatal("complete empty store rejected", err)
	}
	g.Complete = false
	if _, err := g.ScanRoots(); err == nil {
		t.Fatal("partial store certified")
	}
}
