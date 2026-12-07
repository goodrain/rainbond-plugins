package kube

import (
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func versionManifestRow(t *testing.T, id, image string, size uint64) cleanup.Resource {
	t.Helper()
	digest := image[strings.LastIndex(image, "@")+1:]
	repository := strings.TrimPrefix(image[:strings.LastIndex(image, "@")], "hub:5000/")
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://hub:5000", Repository: repository, Digest: digest}
	resourceID, err := locator.ResourceID("r")
	if err != nil {
		t.Fatal(err)
	}
	artifactID, _ := locator.ArtifactID()
	known := true
	return cleanup.Resource{ID: resourceID, ArtifactID: artifactID, Cluster: "r", Category: "registry_unreferenced", ResourceType: "images", Name: id, Images: []string{image}, Locator: &locator, SizeBytes: size, SizeKnown: &known, Observed: true, Tags: []string{id}, Protection: "reference_unknown"}
}

func TestVersionManifestTargetsRequireExclusiveCompleteOwnership(t *testing.T) {
	digest := "sha256:" + strings.Repeat("a", 64)
	manifest := versionManifestRow(t, "v1", "hub:5000/team/app@"+digest, 123)
	known := true
	version := cleanup.Resource{ID: "version:r:service:old", Cluster: "r", Category: "rollbacks", ResourceType: "build_version", Name: "old", Images: []string{"hub:5000/team/app@" + digest}, SizeKnown: &known, Observed: true, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "build_version", Rank: 2}}

	rows := []cleanup.Resource{manifest, version}
	linkKnownReferences(rows)
	rows = bindVersionManifestTargets(rows, true)
	if len(rows[1].ManifestTargets) != 1 || rows[1].Protection != "" || rows[1].ManifestTargets[0].Locator.Digest != digest || rows[1].ManifestTargets[0].SizeBytes != 123 {
		t.Fatalf("exclusive manifest was not bound: %+v", rows[1])
	}

	shared := append([]cleanup.Resource(nil), manifest, version, cleanup.Resource{ID: "other", Cluster: "r", Category: "templates", Images: version.Images})
	linkKnownReferences(shared)
	shared = bindVersionManifestTargets(shared, true)
	if len(shared[1].ManifestTargets) != 0 || shared[1].Protection != "manifest_shared" {
		t.Fatalf("shared manifest became selectable: %+v", shared[1])
	}
}

func TestVersionManifestTargetsAllowOnlyDeclaredSelfEvidence(t *testing.T) {
	digest := "sha256:" + strings.Repeat("c", 64)
	manifest := versionManifestRow(t, "old", "hub:5000/team/app@"+digest, 123)
	known := true
	version := cleanup.Resource{ID: "version:r:service:old", Cluster: "r", Category: "rollbacks", ResourceType: "build_version", Images: manifest.Images, SizeKnown: &known, Observed: true, RetirementSelfReferences: []string{"region-retained-references"}, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "build_version", Rank: 2}}
	aggregate := cleanup.Resource{ID: "region-retained-references", Category: "rollbacks", Images: manifest.Images}

	rows := []cleanup.Resource{manifest, version, aggregate}
	linkKnownReferences(rows)
	rows = bindVersionManifestTargets(rows, true)
	if len(rows[1].ManifestTargets) != 1 || rows[1].Protection != "" {
		t.Fatalf("declared self evidence blocked the exclusive manifest: %+v", rows[1])
	}

	foreign := append([]cleanup.Resource(nil), manifest, version, aggregate, cleanup.Resource{ID: "other", Category: "rollbacks", Images: manifest.Images})
	linkKnownReferences(foreign)
	foreign = bindVersionManifestTargets(foreign, true)
	if len(foreign[1].ManifestTargets) != 0 || foreign[1].Protection != "manifest_shared" {
		t.Fatalf("foreign reference was treated as self evidence: %+v", foreign[1])
	}
}

func TestTemplateVersionRequiresEveryManifestTarget(t *testing.T) {
	digestA := "sha256:" + strings.Repeat("a", 64)
	digestB := "sha256:" + strings.Repeat("b", 64)
	first := versionManifestRow(t, "a", "hub:5000/team/a@"+digestA, 100)
	second := versionManifestRow(t, "b", "hub:5000/team/b@"+digestB, 200)
	known := true
	template := cleanup.Resource{ID: "template:r:1", Cluster: "r", Category: "templates", ResourceType: "template_version", Name: "suite / v1", Images: []string{"hub:5000/team/a@" + digestA, "hub:5000/team/b@" + digestB}, SizeKnown: &known, Observed: true, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "template_version", Rank: 2}}

	rows := []cleanup.Resource{first, second, template}
	linkKnownReferences(rows)
	rows = bindVersionManifestTargets(rows, true)
	if len(rows[2].ManifestTargets) != 2 || rows[2].ManifestTargets[0].Locator.Repository != "team/a" || rows[2].ManifestTargets[1].Locator.Repository != "team/b" {
		t.Fatalf("template manifests were not completely bound: %+v", rows[2])
	}

	rows = []cleanup.Resource{first, template}
	linkKnownReferences(rows)
	rows = bindVersionManifestTargets(rows, true)
	if len(rows[1].ManifestTargets) != 0 || rows[1].Protection != "manifest_inventory_incomplete" {
		t.Fatalf("partial template became selectable: %+v", rows[1])
	}
}

func TestVersionManifestTargetsRequireCompleteReferenceSources(t *testing.T) {
	digest := "sha256:" + strings.Repeat("a", 64)
	known := true
	rows := []cleanup.Resource{
		versionManifestRow(t, "v1", "hub:5000/team/app@"+digest, 123),
		{ID: "version:r:service:old", Cluster: "r", Category: "rollbacks", ResourceType: "build_version", Images: []string{"hub:5000/team/app@" + digest}, SizeKnown: &known, Observed: true, Retirement: &cleanup.RecordRetirement{Protocol: 1, Kind: "build_version", Rank: 2}},
	}
	linkKnownReferences(rows)
	rows = bindVersionManifestTargets(rows, false)
	if len(rows[1].ManifestTargets) != 0 || rows[1].Protection != "manifest_references_incomplete" {
		t.Fatalf("incomplete references authorized deletion: %+v", rows[1])
	}
}
