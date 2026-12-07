package business

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// ObserveRegistryUnused records only periods backed by complete reference
// evidence. It does not choose a cleanup decision or backdate an idle clock.
func (c *Collector) ObserveRegistryUnused(resources []cleanup.Resource, scope string, complete bool) ([]cleanup.Resource, error) {
	if c.observationFile == "" || scope == "" {
		return nil, ErrInventory
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.observationTime()
	next := make(map[string]observation, len(c.observations))
	for id, item := range c.observations {
		if item.Kind != "registry" {
			next[id] = item
		}
	}
	rows := append([]cleanup.Resource(nil), resources...)
	for n := range rows {
		row := &rows[n]
		if row.Category != "registry_unreferenced" {
			continue
		}
		trustedSince := row.UnusedSince
		row.UnusedSince = nil
		row.Decision = "protected"
		if !complete || !row.Observed {
			if row.Protection == "" {
				row.Protection = "reference_unknown"
			}
			row.Reason = "reference_unknown"
			continue
		}
		if row.Protection != "" && row.Protection != "reference_unknown" {
			row.Reason = row.Protection
			continue
		}
		if len(row.References) > 0 {
			row.Protection = "referenced"
			row.Reason = "referenced"
			row.UsageStatus = "referenced"
			continue
		}
		if row.Locator == nil {
			return nil, cleanup.ErrInvalid
		}
		id, err := row.Locator.ResourceID(row.Cluster)
		if err != nil || id != row.ID || row.Cluster != c.region {
			return nil, cleanup.ErrInvalid
		}
		tags := append([]string{}, row.Tags...)
		sort.Strings(tags)
		raw, _ := json.Marshal(struct {
			Scope, Resource string
			Tags            []string
		}{scope, row.ID, tags})
		sum := sha256.Sum256(raw)
		fingerprint := hex.EncodeToString(sum[:])
		previous, exists := c.observations[row.ID]
		if !exists || previous.Kind != "registry" || previous.Fingerprint != fingerprint || previous.Since.IsZero() || now.Before(previous.LastSeen) {
			previous = observation{Kind: "registry", Fingerprint: fingerprint, Since: now}
		}
		if trustedSince != nil && !trustedSince.IsZero() && !trustedSince.After(now) && trustedSince.Before(previous.Since) {
			previous.Since = *trustedSince
		}
		previous.LastSeen = now
		next[row.ID] = previous
		since := previous.Since
		row.UnusedSince = &since
		row.Protection = ""
		row.Reason = ""
		row.UsageStatus = "unreferenced"
	}
	original := c.observations
	c.observations = next
	if err := c.saveObservations(); err != nil {
		c.observations = original
		return nil, err
	}
	return rows, nil
}
