package kube

import (
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"strings"
	"testing"
)

func TestKnownInventoryReferencesAreLinkedWithoutClaimingCompleteness(t *testing.T) {
	rows := []cleanup.Resource{
		{ID: "image", Category: "registry_unreferenced", Images: []string{"registry/app:v1"}, UsageStatus: "unknown", Protection: "reference_unknown"},
		{ID: "template", Category: "templates", Name: "Application / v1", Images: []string{"registry/app:v1"}},
		{ID: "unknown", Category: "registry_unreferenced", Images: []string{"registry/other:v1"}, UsageStatus: "unknown", Protection: "reference_unknown"},
	}
	linkKnownReferences(rows)
	if rows[0].UsageStatus != "referenced" || len(rows[0].References) != 1 || rows[0].Protection != "reference_unknown" || rows[0].UnusedSince != nil {
		t.Fatal("known reference not preserved conservatively")
	}
	if rows[2].UsageStatus != "unknown" {
		t.Fatal("no matching record was misreported as no reference")
	}
}

func TestKnownReferencesRemainUniqueAcrossRepeatedLinking(t *testing.T) {
	rows := []cleanup.Resource{
		{ID: "image", Category: "registry_unreferenced", Images: []string{"registry/app:v1"}},
		{ID: "version", Category: "rollbacks", Images: []string{"registry/app:v1"}},
	}
	linkKnownReferences(rows)
	linkKnownReferences(rows)
	if len(rows[0].References) != 1 || rows[0].References[0].Key != "version" {
		t.Fatalf("repeated linking duplicated a reference: %+v", rows[0].References)
	}
}

func TestTemplateSizesResolveExplicitRegistryAliases(t *testing.T) {
	known := true
	rows := []cleanup.Resource{
		{ID: "image", Category: "registry_unreferenced", Name: "app:v1", Images: []string{"hub.local:5000/app:v1"}, SizeBytes: 100, SizeKnown: &known, Protection: "reference_unknown"},
		{ID: "template", Category: "templates", Name: "订单系统 / v1", Images: []string{"goodrain.me/app:v1"}, Protection: "reference_unknown"},
		{ID: "incomplete", Category: "templates", Images: []string{"goodrain.me/app:v1", "other.invalid/app:v1"}, Protection: "reference_unknown"},
	}
	linkKnownReferences(rows, map[string]string{"goodrain.me": "hub.local:5000"})
	if rows[1].SizeKnown == nil || !*rows[1].SizeKnown || rows[1].SizeBytes != 100 {
		t.Fatal("template size not resolved")
	}
	if rows[2].SizeKnown == nil || *rows[2].SizeKnown {
		t.Fatal("partial size presented as complete")
	}
	if rows[1].Protection != "reference_unknown" || rows[1].UnusedSince != nil {
		t.Fatal("display linkage authorized deletion")
	}
	if len(rows[0].References) != 2 {
		t.Fatal("business references not linked through registry alias")
	}
}

func TestReferenceWithoutTagProtectsLatest(t *testing.T) {
	rows := []cleanup.Resource{
		{ID: "registry", Category: "registry_unreferenced", Images: []string{"hub:5000/app:latest"}},
		{ID: "workload", Category: "nodeResources", Images: []string{"goodrain.me/app"}, References: []cleanup.Reference{{Key: "pod", Kind: "workload", Name: "team / Deployment / app"}}},
	}
	linkKnownReferences(rows, map[string]string{"goodrain.me": "hub:5000"})
	if len(rows[0].References) != 1 {
		t.Fatal("implicit latest did not protect registry manifest", rows[0])
	}
}

func TestRuntimeDigestProtectsImageAfterTagMoves(t *testing.T) {
	old := "sha256:" + strings.Repeat("a", 64)
	rows := []cleanup.Resource{
		{ID: "old-image", Category: "registry_unreferenced", Images: []string{"hub:5000/app@" + old}},
		{ID: "pod", Category: "nodeResources", Images: []string{"goodrain.me/app:latest", old}, References: []cleanup.Reference{{Key: "pod", Kind: "workload", Name: "running"}}},
	}
	linkKnownReferences(rows, map[string]string{"goodrain.me": "hub:5000"})
	if len(rows[0].References) != 1 {
		t.Fatal("running digest lost protection after tag moved")
	}
}

func TestBusinessSizeUsesRepositoryAndDigestNotMutableTag(t *testing.T) {
	known := true
	digest := "sha256:" + strings.Repeat("b", 64)
	rows := []cleanup.Resource{
		{ID: "old", Category: "registry_unreferenced", Images: []string{"hub:5000/app@" + digest}, SizeKnown: &known, SizeBytes: 123},
		{ID: "new", Category: "registry_unreferenced", Images: []string{"hub:5000/app:latest"}, SizeKnown: &known, SizeBytes: 999},
		{ID: "template", Category: "templates", Images: []string{"goodrain.me/app:latest@" + digest, "goodrain.me/app@" + digest}},
		{ID: "version", Category: "rollbacks", Images: []string{"goodrain.me/app:v1@" + digest}},
		{ID: "other", Category: "templates", Images: []string{"other:5000/app@" + digest}},
	}
	linkKnownReferences(rows, map[string]string{"goodrain.me": "hub:5000"})
	for _, row := range rows[2:4] {
		if row.SizeKnown == nil || !*row.SizeKnown || row.SizeBytes != 123 || len(row.Related) != 1 {
			t.Fatalf("digest size linkage failed: %+v", row)
		}
	}
	if rows[4].SizeKnown == nil || *rows[4].SizeKnown {
		t.Fatal("unconfigured registry was treated as the local repository")
	}
}

func TestSizeImagesDoNotNarrowProtectionEvidence(t *testing.T) {
	known := true
	installed := []string{"hub/app:v1"}
	missing := []string{}
	rows := []cleanup.Resource{
		{ID: "installed", Category: "registry_unreferenced", Images: installed, SizeKnown: &known, SizeBytes: 100},
		{ID: "original", Category: "registry_unreferenced", Images: []string{"hub/base:v1"}, SizeKnown: &known, SizeBytes: 500},
		{ID: "template", Category: "templates", Images: []string{"hub/app:v1", "hub/base:v1", "app:v1"}, SizeImages: &installed},
		{ID: "incomplete", Category: "templates", Images: installed, SizeImages: &missing},
	}
	linkKnownReferences(rows)
	if !*rows[2].SizeKnown || rows[2].SizeBytes != 100 {
		t.Fatal("reference evidence distorted artifact size", rows[2])
	}
	if *rows[3].SizeKnown {
		t.Fatal("explicit incomplete size images fell back to references")
	}
	if len(rows[1].References) != 1 {
		t.Fatal("source image protection was removed")
	}
}
