package service

import (
	"fmt"
	"sync"
	"testing"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

func TestComponentGPUConfigCacheLifecycle(t *testing.T) {
	cache := NewComponentGPUConfigCache()

	if cache.Ready() {
		t.Fatal("new cache must not be ready")
	}
	if _, found := cache.Get("service-a"); found {
		t.Fatal("new cache must not contain configs")
	}

	cache.ReplaceAll([]models.ComponentGPUConfig{
		{ServiceID: "service-a", GPUCount: 1, GPUMemory: 4096},
		{ServiceID: "service-b", GPUCount: 2, GPUMemory: 8192},
	})

	if !cache.Ready() {
		t.Fatal("ReplaceAll must mark the cache ready")
	}
	config, found := cache.Get("service-a")
	if !found {
		t.Fatal("expected service-a after ReplaceAll")
	}
	if config.GPUCount != 1 || config.GPUMemory != 4096 {
		t.Fatalf("unexpected cached config: %#v", config)
	}

	cache.ReplaceAll([]models.ComponentGPUConfig{
		{ServiceID: "service-c", GPUCount: 3},
	})
	if _, found := cache.Get("service-a"); found {
		t.Fatal("ReplaceAll must discard entries absent from the replacement")
	}

	cache.Upsert(models.ComponentGPUConfig{ServiceID: "service-c", GPUCount: 4})
	config, found = cache.Get("service-c")
	if !found || config.GPUCount != 4 {
		t.Fatalf("Upsert did not replace the cached value: %#v, found=%v", config, found)
	}

	cache.Delete("service-c")
	if _, found := cache.Get("service-c"); found {
		t.Fatal("Delete must remove the cached config")
	}
}

func TestComponentGPUConfigCacheReturnsValueCopies(t *testing.T) {
	cache := NewComponentGPUConfigCache()
	original := models.ComponentGPUConfig{
		ServiceID:   "service-a",
		GPUCount:    1,
		Description: "original",
	}
	cache.ReplaceAll([]models.ComponentGPUConfig{original})

	returned, found := cache.Get(original.ServiceID)
	if !found {
		t.Fatal("expected cached config")
	}
	returned.GPUCount = 99
	returned.Description = "mutated"

	again, found := cache.Get(original.ServiceID)
	if !found {
		t.Fatal("expected cached config on second read")
	}
	if again.GPUCount != original.GPUCount || again.Description != original.Description {
		t.Fatalf("Get exposed mutable cached state: %#v", again)
	}
}

func TestComponentGPUConfigCacheConcurrentAccess(t *testing.T) {
	cache := NewComponentGPUConfigCache()
	cache.ReplaceAll(nil)

	const (
		workers    = 16
		iterations = 200
	)

	var wg sync.WaitGroup
	for worker := 0; worker < workers; worker++ {
		worker := worker
		wg.Add(1)
		go func() {
			defer wg.Done()
			for iteration := 0; iteration < iterations; iteration++ {
				serviceID := fmt.Sprintf("service-%d", iteration%8)
				cache.Upsert(models.ComponentGPUConfig{
					ServiceID: serviceID,
					GPUCount:  worker + iteration,
				})
				cache.Get(serviceID)
				if iteration%3 == 0 {
					cache.Delete(serviceID)
				}
				cache.Ready()
			}
		}()
	}
	wg.Wait()

	if !cache.Ready() {
		t.Fatal("concurrent operations must not reset cache readiness")
	}
}
