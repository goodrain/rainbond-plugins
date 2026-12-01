package builder

import (
	"fmt"
	"strings"

	kbappsv1 "github.com/apecloud/kubeblocks/apis/apps/v1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/utils/ptr"
)

// Engine builds one of the explicitly supported additional engine layouts.
type Engine struct {
	Builder
	Type string
}

func (b *Engine) BuildCluster(input model.ClusterInput) (*kbappsv1.Cluster, error) {
	p, ok := engine.Profiles[b.Type]
	if !ok || input.Type != b.Type {
		return nil, fmt.Errorf("unsupported engine: %s", input.Type)
	}
	if err := p.ValidateReplicas(input.Replicas); err != nil {
		return nil, err
	}
	if input.Topology != "" && input.Topology != p.Topology {
		return nil, fmt.Errorf("unsupported %s topology: %s", b.Type, input.Topology)
	}
	if input.BackupRepo != "" && !p.Capabilities.Backup {
		return nil, fmt.Errorf("%s does not support backup", b.Type)
	}
	resources, err := input.ParseResources()
	if err != nil {
		return nil, err
	}
	if resources.CPU.Sign() <= 0 || resources.Memory.Sign() <= 0 || resources.Storage.Sign() <= 0 {
		return nil, fmt.Errorf("resources must be positive")
	}
	cluster, err := b.Builder.BuildCluster(input)
	if err != nil {
		return nil, err
	}
	cluster.Spec.ClusterDef, cluster.Spec.Topology = p.ClusterDef, p.Topology
	cluster.Labels = map[string]string{engine.TypeLabel: p.Type}
	c := &cluster.Spec.ComponentSpecs[0]
	c.Name = p.Component
	if p.ClusterDef == "" {
		cluster.Spec.Topology = ""
		c.ComponentDef = p.Component
		if p.DefinitionPrefix != "" {
			c.ComponentDef = p.DefinitionPrefix
		}
	}
	if cluster.Spec.Backup != nil {
		cluster.Spec.Backup.Method = p.BackupMethod
	}
	if b.Type == "clickhouse" {
		// The upstream Addon leaves its initial admin password empty unless
		// the Cluster explicitly supplies a generation policy.
		c.SystemAccounts = []kbappsv1.ComponentSystemAccount{{
			Name: p.Account,
			PasswordConfig: &kbappsv1.PasswordConfig{
				Length:    16,
				NumDigits: 8,
			},
		}}
	}
	if b.Type == "elasticsearch" {
		definition, err := engine.ElasticsearchComponentDef(input.Version)
		if err != nil {
			return nil, err
		}
		c.ComponentDef = definition
		// The pinned Addon's multi-node template looks for a master: group,
		// including when the actual combined component is named mdit.
		// Runtime references also work when a backup creates a new Cluster.
		nodes, hosts := make([]string, input.Replicas), make([]string, input.Replicas)
		for i := range nodes {
			nodes[i] = fmt.Sprintf("${CLUSTER_NAME}-%s-%d", p.Component, i)
			hosts[i] = fmt.Sprintf("%s.${CLUSTER_NAME}-%s-headless.${CLUSTER_NAMESPACE}.svc", nodes[i], p.Component)
		}
		c.Configs = []kbappsv1.ClusterComponentConfig{{
			Name: ptr.To("es-cm"),
			Variables: map[string]string{
				"roles":                "master,data,ingest,transform",
				"version":              input.Version,
				"ALL_CMP_REPLICA_LIST": "master:" + strings.Join(nodes, ","),
				"ALL_CMP_REPLICA_FQDN": "master:" + strings.Join(hosts, ","),
			},
		}}
	}
	if b.Type == "kafka" {
		metadata := c.VolumeClaimTemplates[0].DeepCopy()
		metadata.Name = "metadata"
		metadata.Spec.Resources.Requests[corev1.ResourceStorage] = resource.MustParse("1Gi")
		c.VolumeClaimTemplates = append(c.VolumeClaimTemplates, *metadata)
		// Clients use broker FQDNs after bootstrap. Keep discovery inside K8s.
		c.Env = append(c.Env, corev1.EnvVar{Name: "KB_BROKER_DIRECT_POD_ACCESS", Value: "false"})
	}
	applyRainbondComponentLabels(cluster, input.RBDService)
	return cluster, nil
}
