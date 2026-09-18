package service

import (
	"sync"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

// ComponentGPUConfigCache stores immutable ComponentGPUConfig values for the
// admission request path.
type ComponentGPUConfigCache struct {
	mu      sync.RWMutex
	configs map[string]models.ComponentGPUConfig
	ready   bool
}

// NewComponentGPUConfigCache creates an empty cache that is not ready until a
// successful ReplaceAll preload.
func NewComponentGPUConfigCache() *ComponentGPUConfigCache {
	return &ComponentGPUConfigCache{
		configs: make(map[string]models.ComponentGPUConfig),
	}
}

// ReplaceAll atomically replaces all cached configs and marks the cache ready.
func (c *ComponentGPUConfigCache) ReplaceAll(configs []models.ComponentGPUConfig) {
	replacement := make(map[string]models.ComponentGPUConfig, len(configs))
	for _, config := range configs {
		replacement[config.ServiceID] = config
	}

	c.mu.Lock()
	c.configs = replacement
	c.ready = true
	c.mu.Unlock()
}

// Get returns a copy of the config identified by serviceID.
func (c *ComponentGPUConfigCache) Get(serviceID string) (models.ComponentGPUConfig, bool) {
	c.mu.RLock()
	config, found := c.configs[serviceID]
	c.mu.RUnlock()
	return config, found
}

// Upsert inserts or replaces one cached config.
func (c *ComponentGPUConfigCache) Upsert(config models.ComponentGPUConfig) {
	c.mu.Lock()
	c.configs[config.ServiceID] = config
	c.mu.Unlock()
}

// Delete removes one cached config.
func (c *ComponentGPUConfigCache) Delete(serviceID string) {
	c.mu.Lock()
	delete(c.configs, serviceID)
	c.mu.Unlock()
}

// Ready reports whether the initial database preload completed successfully.
func (c *ComponentGPUConfigCache) Ready() bool {
	c.mu.RLock()
	ready := c.ready
	c.mu.RUnlock()
	return ready
}
