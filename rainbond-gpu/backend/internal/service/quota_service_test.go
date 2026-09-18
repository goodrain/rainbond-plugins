package service

import (
	"testing"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

func TestApplyNamespaceAllocationsAddsAllocatedMemoryToQuotaResponse(t *testing.T) {
	quotas := []models.NamespaceGPUQuota{
		{
			Namespace: "team-a",
			Quotas: models.GPUTypeQuotas{
				"nvidia.com/gpu": {MemoryLimit: 8192},
			},
		},
		{Namespace: "team-b", Quotas: models.GPUTypeQuotas{}},
	}

	applyNamespaceAllocations(quotas, map[string]int64{
		"team-a": 3072,
		"team-b": 4096,
	})

	teamA := quotas[0].Quotas["nvidia.com/gpu"]
	if teamA.MemoryLimit != 8192 || teamA.MemoryAllocated != 3072 {
		t.Fatalf("unexpected configured quota: %#v", teamA)
	}
	teamB := quotas[1].Quotas["nvidia.com/gpu"]
	if teamB.MemoryLimit != 0 || teamB.MemoryAllocated != 4096 {
		t.Fatalf("unexpected unconfigured quota allocation: %#v", teamB)
	}
}
