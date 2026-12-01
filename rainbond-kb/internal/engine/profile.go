// Package engine defines the layouts and operations implemented by this adapter.
package engine

import (
	"fmt"
	"strings"
)

const TypeLabel = "rainbond.io/database-type"

type Port struct {
	Name     string `json:"name"`
	Port     int    `json:"port"`
	Protocol string `json:"protocol"`
}

type Capabilities struct {
	Start             bool `json:"start"`
	Stop              bool `json:"stop"`
	Restart           bool `json:"restart"`
	HorizontalScaling bool `json:"horizontal_scaling"`
	ScaleIn           bool `json:"scale_in"`
	VerticalScaling   bool `json:"vertical_scaling"`
	VolumeExpansion   bool `json:"volume_expansion"`
	Parameters        bool `json:"parameters"`
	Backup            bool `json:"backup"`
	Restore           bool `json:"restore"`
	ExternalAccess    bool `json:"external_access"`
}

type Profile struct {
	Type             string       `json:"-"`
	Component        string       `json:"component"`
	ComponentVersion string       `json:"-"`
	DefinitionPrefix string       `json:"-"`
	ClusterDef       string       `json:"-"`
	Topology         string       `json:"topology"`
	DefaultReplicas  int32        `json:"default_replicas"`
	AllowedReplicas  []int32      `json:"allowed_replicas"`
	Ports            []Port       `json:"ports"`
	Capabilities     Capabilities `json:"capabilities"`
	Account          string       `json:"-"`
	BackupMethod     string       `json:"-"`
	ConfigName       string       `json:"-"`
}

// Profiles deliberately lists only implemented topologies. Upstream features do
// not become platform capabilities merely by installing a newer Addon.
var Profiles = map[string]Profile{
	"mongodb":       {Type: "mongodb", Component: "mongodb", ComponentVersion: "mongodb", ClusterDef: "mongodb", Topology: "replicaset", DefaultReplicas: 3, AllowedReplicas: []int32{1, 3, 5, 7}, Account: "root", BackupMethod: "dump", Ports: []Port{{"mongodb", 27017, "tcp"}}, Capabilities: caps(true, true, true, false, true)},
	"kafka":         {Type: "kafka", Component: "kafka-combine", ComponentVersion: "kafka-combine", ClusterDef: "kafka", Topology: "combined", DefaultReplicas: 3, AllowedReplicas: []int32{1, 3}, ConfigName: "kafka-configuration-tpl", Ports: []Port{{"kafka", 9092, "tcp"}}, Capabilities: caps(false, false, true, true, false)},
	"elasticsearch": {Type: "elasticsearch", Component: "mdit", ComponentVersion: "elasticsearch", ClusterDef: "elasticsearch", Topology: "mdit", DefaultReplicas: 3, AllowedReplicas: []int32{3, 4, 5, 6, 7}, Account: "elastic", BackupMethod: "full-backup", Ports: []Port{{"elasticsearch", 9200, "http"}}, Capabilities: caps(true, false, true, false, true)},
	"minio":         {Type: "minio", Component: "minio", ComponentVersion: "minio", DefaultReplicas: 4, AllowedReplicas: []int32{4}, Account: "root", Ports: []Port{{"minio", 9000, "http"}, {"minio-console", 9001, "http"}}, Capabilities: caps(false, false, false, false, false)},
	"clickhouse":    {Type: "clickhouse", Component: "clickhouse", ComponentVersion: "clickhouse", DefinitionPrefix: "clickhouse-1", Topology: "standalone", DefaultReplicas: 1, AllowedReplicas: []int32{1}, Account: "admin", BackupMethod: "full", ConfigName: "clickhouse-tpl", Ports: []Port{{"clickhouse", 9000, "tcp"}, {"clickhouse-http", 8123, "http"}}, Capabilities: caps(false, false, true, true, true)},
}

func caps(horizontal, scaleIn, volume, parameters, backup bool) Capabilities {
	return Capabilities{Start: true, Stop: true, Restart: true, HorizontalScaling: horizontal, ScaleIn: scaleIn, VerticalScaling: true, VolumeExpansion: volume, Parameters: parameters, Backup: backup, Restore: backup, ExternalAccess: false}
}

func (p Profile) ValidateReplicas(replicas int32) error {
	for _, allowed := range p.AllowedReplicas {
		if replicas == allowed {
			return nil
		}
	}
	return fmt.Errorf("%s topology %s requires replicas in %v", p.Type, p.Topology, p.AllowedReplicas)
}

// ElasticsearchComponentDef selects the combined-role definition, excluding
// the dedicated master/data definitions matched by the upstream topology.
func ElasticsearchComponentDef(version string) (string, error) {
	major, _, ok := strings.Cut(version, ".")
	if !ok || (major != "7" && major != "8") {
		return "", fmt.Errorf("unsupported Elasticsearch version: %s", version)
	}
	return "elasticsearch-" + major, nil
}
