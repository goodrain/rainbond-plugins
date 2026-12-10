package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/nodeprobe"
)

func TestNodeImagePlanAcceptsOnlyBoundRuntimeImage(t *testing.T) {
	entry := strings.Repeat("a", 64)
	id := sha256.Sum256([]byte("rainbond/node-uid\x00cri_image\x00sha256:" + entry))
	var target cleanup.ManagedTarget
	if err := json.Unmarshal([]byte(`{"nodeUid":"node-uid","storageId":"store","entry":"`+entry+`","fingerprint":"`+strings.Repeat("b", 64)+`","kind":"images"}`), &target); err != nil {
		t.Fatal(err)
	}
	metadata := `{"protocol":1,"id":"sha256:` + entry + `","tags":null,"digests":null,"size":123}`
	fingerprint := sha256.Sum256([]byte(metadata))
	target.Fingerprint = hex.EncodeToString(fingerprint[:])
	plan := nodeprobe.NodeTaskPlan{Protocol: 1, Config: nodeprobe.Config{Region: "rainbond", Node: "node", NodeUID: "node-uid", RuntimeEndpoint: "unix:///runtime/containerd.sock", Roots: []nodeprobe.Root{{Kind: "cache", StorageID: "store", Path: "/cache/build"}}}, Resource: cleanup.Resource{ImageMetadata: metadata, ID: hex.EncodeToString(id[:]), Cluster: "rainbond", Category: "nodeResources", ResourceType: "images", Source: "cri_images", Node: "node", NodeUID: "node-uid", Name: "example/app:v1", Owner: "store", Runtime: "unix:///runtime/containerd.sock", ManagedTarget: &target, Decision: "direct"}}
	raw, err := json.Marshal(plan)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := decodePlan(raw); err != nil {
		t.Fatalf("bound image plan must reach the CRI executor: %v", err)
	}
	plan.Resource.Runtime = "unix:///unrelated.sock"
	raw, _ = json.Marshal(plan)
	if _, err := decodePlan(raw); err == nil {
		t.Fatal("unbound runtime accepted")
	}
}
