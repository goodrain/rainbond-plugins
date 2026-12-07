package registry

import (
	"testing"
)

func TestGCPlanPreservesSharedLayersAndUnselectedManifests(t *testing.T) {
	shared, exclusive := digest("shared"), digest("exclusive")
	a, b := digest("manifest-a"), digest("manifest-b")
	graph := ManifestGraph{StorageID: "store", Complete: true, Manifests: []ManifestNode{
		{Repository: "app", Digest: a, Blobs: map[string]uint64{shared: 10, exclusive: 20}},
		{Repository: "app", Digest: b, Blobs: map[string]uint64{shared: 10}},
	}}
	plan, err := graph.PlanRemoval([]ManifestKey{{Repository: "app", Digest: a}})
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Blobs) != 2 || plan.Blobs[exclusive] != 20 {
		t.Fatal("exclusive layer or manifest missing", plan)
	}
	if _, ok := plan.Blobs[shared]; ok {
		t.Fatal("shared layer scheduled for deletion")
	}
	if _, ok := plan.Blobs[b]; ok {
		t.Fatal("unselected manifest scheduled for deletion")
	}
	if plan.LogicalBytes != 20 {
		t.Fatal("unknown manifest size must not be added", plan)
	}
}

func TestGCPlanProtectsMultiArchChildrenAndCrossRepositoryContent(t *testing.T) {
	parent, child, layer := digest("index"), digest("child"), digest("layer")
	graph := ManifestGraph{StorageID: "store", Complete: true, Manifests: []ManifestNode{
		{Repository: "app", Digest: parent, Children: []string{child}},
		{Repository: "app", Digest: child, Blobs: map[string]uint64{layer: 42}},
		{Repository: "other", Digest: child, Blobs: map[string]uint64{layer: 42}},
	}}
	if _, err := graph.PlanRemoval([]ManifestKey{{Repository: "app", Digest: child}}); err == nil {
		t.Fatal("retained index broken")
	}
	plan, err := graph.PlanRemoval([]ManifestKey{{Repository: "app", Digest: parent}, {Repository: "app", Digest: child}})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := plan.Blobs[child]; ok {
		t.Fatal("cross-repository manifest removed")
	}
	if _, ok := plan.Blobs[layer]; ok {
		t.Fatal("cross-repository layer removed")
	}
}

func TestGCPlanRefusesIncompleteOrInconsistentGraphs(t *testing.T) {
	a, b := digest("a"), digest("b")
	for _, g := range []ManifestGraph{
		{StorageID: "store", Complete: false, Manifests: []ManifestNode{{Repository: "app", Digest: a}}},
		{StorageID: "store", Complete: true, Manifests: []ManifestNode{{Repository: "app", Digest: a, Children: []string{b}}}},
		{StorageID: "store", Complete: true, Manifests: []ManifestNode{{Repository: "app", Digest: a, Children: []string{a}}}},
		{StorageID: "store", Complete: true, Manifests: []ManifestNode{{Repository: "app", Digest: a}, {Repository: "app", Digest: a}}},
		{StorageID: "store", Complete: true, Manifests: []ManifestNode{{Repository: "app", Digest: a, Blobs: map[string]uint64{b: 2}}, {Repository: "other", Digest: a, Blobs: map[string]uint64{b: 3}}}},
	} {
		if _, err := g.PlanRemoval([]ManifestKey{{Repository: "app", Digest: a}}); err == nil {
			t.Fatal("incomplete graph accepted", g)
		}
	}
}

func TestGCPlanSelectionAndCanonicalRevision(t *testing.T) {
	a, b := digest("a"), digest("b")
	graph := ManifestGraph{StorageID: "s", Complete: true, Manifests: []ManifestNode{{Repository: "app", Digest: a, SizeKnown: true, SizeBytes: 20}, {Repository: "app", Digest: b, SizeKnown: true, SizeBytes: 30}}}
	selected := []ManifestKey{{Repository: "app", Digest: a}}
	p, err := graph.PlanRemoval(selected)
	if err != nil {
		t.Fatal(err)
	}
	if !p.SizeKnown || p.LogicalBytes != 20 || len(p.Blobs) != 1 {
		t.Fatal(p)
	}
	graph.Manifests[0], graph.Manifests[1] = graph.Manifests[1], graph.Manifests[0]
	p2, err := graph.PlanRemoval(selected)
	if err != nil || p.Revision != p2.Revision {
		t.Fatal("iteration order changed confirmation", err)
	}
	for _, selection := range [][]ManifestKey{nil, {{Repository: "other", Digest: a}}, {{Repository: "app", Digest: a}, {Repository: "app", Digest: a}}} {
		if _, err := graph.PlanRemoval(selection); err == nil {
			t.Fatal("invalid selection accepted")
		}
	}
}

func TestGCPlanRejectsOverflow(t *testing.T) {
	a, b, c := digest("a"), digest("b"), digest("c")
	graph := ManifestGraph{StorageID: "s", Complete: true, Manifests: []ManifestNode{{Repository: "app", Digest: a, Blobs: map[string]uint64{b: ^uint64(0), c: 1}}}}
	if _, err := graph.PlanRemoval([]ManifestKey{{Repository: "app", Digest: a}}); err == nil {
		t.Fatal("size wrapped")
	}
}
