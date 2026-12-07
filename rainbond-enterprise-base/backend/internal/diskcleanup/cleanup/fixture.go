package cleanup

import (
	"context"
	_ "embed"
	"encoding/json"
	"time"
)

//go:embed fixture.json
var fixtureJSON []byte

// FixtureProvider is only enabled explicitly on a loopback development listener.
// It never connects to or deletes anything in a real cluster.
type FixtureProvider struct{ resources []Resource }

func NewFixtureProvider() *FixtureProvider {
	var rows []struct {
		ID, Category, Cluster, Name, Owner, Node, ResourceType, Protection string
		Size                                                               float64
		IdleDays, AgeDays                                                  int
		PolicyOnly                                                         bool
		Refs                                                               []struct {
			Key, Kind, Name string
			Rank, IdleDays  int
		}
	}
	if err := json.Unmarshal(fixtureJSON, &rows); err != nil {
		panic(err)
	}
	p := &FixtureProvider{}
	now := time.Now().UTC().Truncate(time.Hour)
	for _, v := range rows {
		days := v.IdleDays
		if v.AgeDays > 0 {
			days = v.AgeDays
		}
		since := now.Add(-time.Duration(days) * 24 * time.Hour)
		r := Resource{ID: v.ID, Category: v.Category, Cluster: v.Cluster, Name: v.Name, Owner: v.Owner, Node: v.Node, ResourceType: v.ResourceType, Protection: v.Protection, SizeBytes: uint64(v.Size * 1024 * 1024 * 1024), UnusedSince: &since, Observed: true, PolicyOnly: v.PolicyOnly}
		for _, a := range v.Refs {
			at := now.Add(-time.Duration(a.IdleDays) * 24 * time.Hour)
			r.References = append(r.References, Reference{Key: a.Key, Kind: a.Kind, Name: a.Name, Rank: a.Rank, UnusedSince: &at})
		}
		p.resources = append(p.resources, r)
	}
	return p
}
func (p *FixtureProvider) Clusters(context.Context) ([]Cluster, error) {
	return []Cluster{{"prod", "生产集群", 3}, {"test", "测试集群", 2}, {"edge", "边缘集群", 1}}, nil
}
func (p *FixtureProvider) Overview(_ context.Context, id string) (Overview, error) {
	sizes := map[string][3]uint64{"prod": {600, 528, 3}, "test": {300, 144, 2}, "edge": {200, 72, 1}}
	v, ok := sizes[id]
	if !ok {
		return Overview{}, ErrNotFound
	}
	cap, used := (v[0] << 30), (v[1] << 30)
	free := cap - used
	caps := []Capability{}
	for _, c := range []string{"nodeResources", "templates", "rollbacks", "registry_unreferenced", "logs", "uploads"} {
		capability := Capability{Category: c, Status: "ready", CanConfigure: true, CanDelete: c != "logs"}
		if c == "logs" && id != "prod" {
			capability.CanConfigure = false
			capability.Status = "not_installed"
			if id == "edge" {
				capability.Status = "unavailable"
			}
		}
		caps = append(caps, capability)
	}
	return Overview{Cluster: id, Nodes: int(v[2]), CapacityBytes: &cap, UsedBytes: used, AvailableBytes: &free, Status: "ready", ObservedAt: time.Now().UTC(), Capabilities: caps}, nil
}
func (p *FixtureProvider) Inventory(_ context.Context, id string) ([]Resource, error) {
	out := []Resource{}
	for _, r := range p.resources {
		if r.Cluster == id {
			out = append(out, clone(r))
		}
	}
	return out, nil
}
func (p *FixtureProvider) CheckOperation(_ context.Context, cluster, category, operation string) error {
	if cluster != "prod" && cluster != "test" && cluster != "edge" {
		return ErrNotFound
	}
	if _, known := DefaultRules()[category]; !known {
		return ErrUnsupported
	}
	switch operation {
	case OperationConfigure:
		if category != "logs" || cluster == "prod" {
			return nil
		}
	case OperationDelete:
		if category != "logs" {
			return nil
		}
	}
	return ErrUnsupported
}
func (p *FixtureProvider) ApplyPolicy(ctx context.Context, cluster, category string, _ Rule) error {
	return p.CheckOperation(ctx, cluster, category, OperationConfigure)
}
func (p *FixtureProvider) Delete(ctx context.Context, cluster string, items []Resource) (DeleteResult, error) {
	result := DeleteResult{}
	owners := map[string]bool{}
	for _, item := range items {
		if err := p.CheckOperation(ctx, cluster, item.Category, OperationDelete); err != nil {
			return DeleteResult{}, err
		}
		result.Items = append(result.Items, ItemResult{ResourceID: item.ID, State: "deleted"})
		for _, owner := range item.Actions {
			if !owners[owner.Key] {
				result.ReleasedReferences = append(result.ReleasedReferences, owner.Key)
				owners[owner.Key] = true
			}
		}
	}
	return result, nil
}
