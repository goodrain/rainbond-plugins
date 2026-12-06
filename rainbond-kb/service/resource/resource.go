// Package resource 提供集群资源相关操作
package resource

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/mono"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/kbkit"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/registry"

	kbappsv1 "github.com/apecloud/kubeblocks/apis/apps/v1"
	storagev1 "k8s.io/api/storage/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

// Service 提供集群资源相关操作
type Service struct {
	client client.Client
}

func NewService(c client.Client) *Service {
	return &Service{
		client: c,
	}
}

// GetStorageClasses 返回集群中所有的 StorageClass 的名称
func (s *Service) GetStorageClasses(ctx context.Context) (model.StorageClasses, error) {
	var scList storagev1.StorageClassList
	if err := s.client.List(ctx, &scList); err != nil {
		return nil, fmt.Errorf("list StorageClass: %w", err)
	}
	names := make([]string, 0, len(scList.Items))
	for _, sc := range scList.Items {
		names = append(names, sc.Name)
	}

	return mono.Sorted(names), nil
}

// GetAddons 获取所有可用的 Addon（数据库类型与版本）
func (s *Service) GetAddons(ctx context.Context) ([]*model.Addon, error) {
	var cmpvList kbappsv1.ComponentVersionList
	if err := s.client.List(ctx, &cmpvList); err != nil {
		return nil, fmt.Errorf("get component version list: %w", err)
	}

	addons := make([]*model.Addon, 0, len(cmpvList.Items))
	var definitions kbappsv1.ComponentDefinitionList
	var clusters kbappsv1.ClusterDefinitionList
	if err := s.client.List(ctx, &definitions); err != nil {
		return nil, fmt.Errorf("list ComponentDefinitions: %w", err)
	}
	if err := s.client.List(ctx, &clusters); err != nil {
		return nil, fmt.Errorf("list ClusterDefinitions: %w", err)
	}
	for _, item := range cmpvList.Items {
		logicalType := item.Name
		var profile *engine.Profile
		for _, p := range engine.Profiles {
			if p.ComponentVersion == item.Name {
				copy := p
				profile = &copy
				logicalType = p.Type
				break
			}
		}
		if _, additional := engine.Profiles[item.Name]; additional && profile == nil {
			continue
		}
		releases := make([]string, 0, len(item.Spec.Releases))
		for _, release := range item.Spec.Releases {
			if profile != nil && !layoutAvailable(*profile, item, release.Name, definitions.Items, clusters.Items) {
				continue
			}
			releases = append(releases, release.ServiceVersion)
		}
		if len(releases) == 0 {
			continue
		}

		addon := &model.Addon{
			Type:            logicalType,
			Version:         slices.Compact(mono.Sorted(releases)),
			IsSupportBackup: kbkit.IsSupportBackup(logicalType),
			Profile:         profile,
		}
		addons = append(addons, addon)
	}

	return mono.FilterThenSort(addons, filterSupportedAddons, databaseDisplayLess), nil
}

// Prefer common databases in the creation picker; keep other supported engines
// in a deterministic order after the preferred entries.
var databaseDisplayOrder = map[string]int{
	"mysql": 0, "redis": 1, "postgresql": 2, "mongodb": 3, "rabbitmq": 4,
	"kafka": 5, "elasticsearch": 6, "minio": 7, "clickhouse": 8,
}

func databaseDisplayLess(a, b *model.Addon) bool {
	priority := func(name string) int {
		if rank, ok := databaseDisplayOrder[name]; ok {
			return rank
		}
		return len(databaseDisplayOrder)
	}
	left, right := priority(a.Type), priority(b.Type)
	if left != right {
		return left < right
	}
	return a.Type < b.Type
}

// GetClusterPort 返回指定数据库在 KubeBlocks service 中的目标端口
func (s *Service) GetClusterPort(ctx context.Context, serviceID string) int {
	cluster, err := kbkit.GetClusterByServiceID(ctx, s.client, serviceID)
	if err != nil {
		return -1
	}
	adapter, ok := registry.Cluster[kbkit.ClusterType(cluster)]
	if !ok {
		return -1
	}
	return adapter.Coordinator.TargetPort()
}

func matchesDefinition(pattern, name string) bool {
	if strings.HasPrefix(pattern, "^") {
		matched, err := regexp.MatchString(pattern, name)
		return err == nil && matched
	}
	return strings.HasPrefix(name, pattern)
}

func layoutAvailable(p engine.Profile, cv kbappsv1.ComponentVersion, release string, definitions []kbappsv1.ComponentDefinition, clusters []kbappsv1.ClusterDefinition) bool {
	if cv.Status.Phase == kbappsv1.UnavailablePhase {
		return false
	}
	pattern := p.Component
	if p.DefinitionPrefix != "" {
		pattern = p.DefinitionPrefix
	}
	if p.ClusterDef != "" {
		pattern = ""
		for _, cd := range clusters {
			if cd.Name != p.ClusterDef || cd.Status.Phase == kbappsv1.UnavailablePhase {
				continue
			}
			for _, topology := range cd.Spec.Topologies {
				if topology.Name != p.Topology {
					continue
				}
				for _, component := range topology.Components {
					if component.Name == p.Component {
						pattern = component.CompDef
					}
				}
			}
		}
		if pattern == "" {
			return false
		}
	}
	for _, rule := range cv.Spec.CompatibilityRules {
		if !slices.Contains(rule.Releases, release) {
			continue
		}
		for _, def := range definitions {
			if def.Status.Phase == kbappsv1.UnavailablePhase || !matchesDefinition(pattern, def.Name) {
				continue
			}
			if p.Type == "elasticsearch" {
				combined, err := engine.ElasticsearchComponentDef(release)
				if err != nil || (def.Name != combined && !strings.HasPrefix(def.Name, combined+"-")) {
					continue
				}
			}
			for _, allowed := range rule.CompDefs {
				if matchesDefinition(allowed, def.Name) {
					return true
				}
			}
		}
	}
	return false
}

// ValidateEngineInput checks the same installed-resource intersection used by
// discovery, so direct API callers cannot bypass the version/layout checks.
func ValidateEngineInput(ctx context.Context, c client.Client, input model.ClusterInput) error {
	if _, additional := engine.Profiles[input.Type]; !additional {
		return nil
	}
	addons, err := NewService(c).GetAddons(ctx)
	if err != nil {
		return err
	}
	for _, addon := range addons {
		if addon.Type == input.Type && slices.Contains(addon.Version, input.Version) {
			return nil
		}
	}
	return fmt.Errorf("%s %s has no compatible installed ComponentVersion/ComponentDefinition/topology", input.Type, input.Version)
}

// filterSupportedAddons mono.Filter 的过滤函数
// 仅返回在 _clusterRegistry 中声明过的数据库类型，确保返回值与系统实际可创建的类型一致。
// 判定是否受 Block Mechanica 支持时, 不同 toplogy 的 addon 视为同一类型
func filterSupportedAddons(addon *model.Addon) bool {
	t := addon.Type
	// TODO
	/* if i := strings.LastIndex(t, "-"); i > 0 {
	    t = t[:i]
	} */
	_, ok := registry.Cluster[t]
	return ok
}
