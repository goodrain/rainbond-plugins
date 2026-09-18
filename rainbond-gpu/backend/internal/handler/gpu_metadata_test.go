package handler

import (
	"context"
	"testing"

	"github.com/rainbond/rainbond-gpu/pkg/gpu"
	"github.com/rainbond/rainbond-gpu/pkg/rainbond"
)

type fakeComponentMetadataProvider struct {
	t                *testing.T
	componentCalls   int
	teamAliasesCalls int
}

func (f *fakeComponentMetadataProvider) GetTeamAliases(
	_ context.Context,
	_ string,
) (map[string]string, error) {
	f.teamAliasesCalls++
	return map[string]string{"tenant-1": "admin 工作空间", "default": "admin 工作空间"}, nil
}

func (f *fakeComponentMetadataProvider) GetComponentMetadata(
	_ context.Context,
	_, regionName, teamName, serviceAlias string,
) (*rainbond.ComponentMetadata, error) {
	f.componentCalls++
	if regionName != "rainbond" || teamName != "default" || serviceAlias != "gr5ebd7a" {
		f.t.Fatalf("unexpected metadata lookup %s/%s/%s", regionName, teamName, serviceAlias)
	}
	return &rainbond.ComponentMetadata{
		ServiceID:       "service-1",
		ComponentName:   "demo-2048",
		ApplicationName: "demo-app",
	}, nil
}

func TestEnrichGPUOverviewMetadata(t *testing.T) {
	provider := &fakeComponentMetadataProvider{t: t}
	overview := &gpu.GPUOverview{
		Nodes: []gpu.GPUNodeInfo{
			{
				GPUCards: []gpu.GPUCard{
					{
						Allocations: []gpu.GPUAllocation{
							{Source: gpu.AllocationSourcePlatform, TenantID: "tenant-1", TeamName: "default", TeamAlias: "default", ComponentName: "gr5ebd7a", ServiceID: "service-1"},
							{Source: gpu.AllocationSourcePlatform, TenantID: "tenant-1", TeamName: "default", TeamAlias: "default", ComponentName: "gr5ebd7a", ServiceID: "service-1"},
							{Source: gpu.AllocationSourceYAML, TeamName: "default", ComponentName: "manual-pod"},
						},
					},
				},
			},
		},
	}

	enrichGPUOverviewMetadata(context.Background(), overview, "GRJWT user-token", "rainbond", provider)

	allocations := overview.Nodes[0].GPUCards[0].Allocations
	if provider.componentCalls != 1 {
		t.Fatalf("expected duplicate component lookups to be deduplicated, got %d calls", provider.componentCalls)
	}
	if provider.teamAliasesCalls != 1 {
		t.Fatalf("expected team aliases to be queried once, got %d calls", provider.teamAliasesCalls)
	}
	for index := 0; index < 2; index++ {
		if allocations[index].ComponentName != "demo-2048" ||
			allocations[index].ApplicationName != "demo-app" ||
			allocations[index].TeamAlias != "admin 工作空间" {
			t.Fatalf("allocation %d was not enriched: %#v", index, allocations[index])
		}
	}
	if allocations[2].ComponentName != "manual-pod" {
		t.Fatalf("unknown/YAML allocation must not be enriched: %#v", allocations[2])
	}
}
