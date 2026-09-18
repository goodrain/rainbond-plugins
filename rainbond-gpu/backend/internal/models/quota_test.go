package models

import (
	"strings"
	"testing"
)

func TestGPUTypeQuotasValueDoesNotPersistRuntimeAllocation(t *testing.T) {
	value, err := (GPUTypeQuotas{
		"nvidia.com/gpu": {MemoryLimit: 8192, MemoryAllocated: 3072},
	}).Value()
	if err != nil {
		t.Fatalf("Value returned error: %v", err)
	}
	serialized, ok := value.([]byte)
	if !ok {
		t.Fatalf("expected JSON bytes, got %T", value)
	}
	if strings.Contains(string(serialized), "memory_allocated") {
		t.Fatalf("runtime allocation must not be persisted: %s", serialized)
	}
}
