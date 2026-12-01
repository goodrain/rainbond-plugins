package cluster

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"cuelang.org/go/cue"
	"cuelang.org/go/cue/cuecontext"
	kb "github.com/apecloud/kubeblocks/apis/apps/v1"
	params "github.com/apecloud/kubeblocks/apis/parameters/v1alpha1"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service/registry"
	core "k8s.io/api/core/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

type clickhouseParameter struct {
	model.Parameter
	schema cue.Value
	file   string
}

// Bind files through the installed ComponentDefinition configs and the renderer,
// rather than assuming that multiple files share the same generated ConfigMap.
func (s *Service) clickhouseFiles(ctx context.Context, cluster *kb.Cluster) (map[string]string, *params.ParamConfigRenderer, error) {
	component, err := s.determineComponentName(cluster)
	if err != nil {
		return nil, nil, err
	}
	def, err := s.resolveComponentDefinition(ctx, cluster, component)
	if err != nil {
		return nil, nil, err
	}
	renderer, err := s.findParamConfigRenderer(ctx, def)
	if err != nil {
		return nil, nil, err
	}
	files := map[string]string{}
	for _, binding := range def.Spec.Configs {
		var cm core.ConfigMap
		name := cluster.Name + "-" + component + "-" + binding.Name
		if err := s.client.Get(ctx, client.ObjectKey{Namespace: cluster.Namespace, Name: name}, &cm); err != nil {
			if client.IgnoreNotFound(err) == nil {
				continue
			}
			return nil, nil, fmt.Errorf("read configuration %s: %w", name, err)
		}
		for _, config := range renderer.Spec.Configs {
			if content, ok := cm.Data[config.Name]; ok {
				if _, duplicate := files[config.Name]; duplicate {
					return nil, nil, fmt.Errorf("ambiguous configuration file %s", config.Name)
				}
				files[config.Name] = content
			}
		}
	}
	for _, config := range renderer.Spec.Configs {
		if _, ok := files[config.Name]; !ok {
			return nil, nil, fmt.Errorf("configuration file %s is not ready", config.Name)
		}
	}
	return files, renderer, nil
}

func cueLeaf(schema cue.Value, path string) cue.Value {
	value := schema
	for _, segment := range strings.Split("clickhouse."+path, ".") {
		next := value.LookupPath(cue.MakePath(cue.Str(segment)))
		if !next.Exists() {
			next = value.LookupPath(cue.MakePath(cue.AnyString))
		}
		value = next
	}
	return value
}

func (s *Service) clickhouseParameters(ctx context.Context, cluster *kb.Cluster) (map[string]clickhouseParameter, error) {
	files, renderer, err := s.clickhouseFiles(ctx, cluster)
	if err != nil {
		return nil, err
	}
	defs, err := s.getParameterDefinitions(ctx, renderer)
	if err != nil {
		return nil, err
	}
	result := map[string]clickhouseParameter{}
	for _, pd := range defs {
		if pd.Spec.ParametersSchema == nil || pd.Spec.ParametersSchema.CUE == "" {
			return nil, fmt.Errorf("ClickHouse file %s has no CUE schema", pd.Spec.FileName)
		}
		content, ok := files[pd.Spec.FileName]
		if !ok {
			return nil, fmt.Errorf("unbound parameters file %s", pd.Spec.FileName)
		}
		context := cuecontext.New()
		compiled := context.CompileString(pd.Spec.ParametersSchema.CUE)
		if err := compiled.Err(); err != nil {
			return nil, fmt.Errorf("compile parameters schema: %w", err)
		}
		schema := compiled.LookupPath(cue.MakePath(cue.Def(pd.Spec.ParametersSchema.TopLevelKey)))
		if !schema.Exists() {
			return nil, fmt.Errorf("missing CUE definition %s", pd.Spec.ParametersSchema.TopLevelKey)
		}
		entries, err := registry.Cluster["clickhouse"].Coordinator.ParseParameters(map[string]string{pd.Spec.FileName: content})
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			leaf := cueLeaf(schema, entry.Name)
			if !leaf.Exists() || leaf.Err() != nil {
				continue
			} // Never invent unconstrained editable parameters.
			kind := leaf.IncompleteKind()
			var typ model.ParameterType
			switch {
			case kind == cue.IntKind:
				typ = model.ParameterTypeInteger
			case kind == cue.NumberKind || kind == cue.FloatKind:
				typ = model.ParameterTypeNumber
			case kind == cue.BoolKind:
				typ = model.ParameterTypeBoolean
			case kind == cue.StringKind:
				typ = model.ParameterTypeString
			default:
				continue
			}
			value, err := typedClickhouseValue(typ, entry.Value)
			if err != nil {
				return nil, err
			}
			full := "clickhouse." + entry.Name
			immutable := false
			dynamic := false
			for _, name := range pd.Spec.ImmutableParameters {
				if full == name || strings.HasPrefix(full, name+".") {
					immutable = true
				}
			}
			for _, name := range pd.Spec.DynamicParameters {
				if full == name || entry.Name == name {
					dynamic = true
				}
			}
			if _, duplicate := result[entry.Name]; duplicate {
				return nil, fmt.Errorf("ambiguous parameter path %s", entry.Name)
			}
			result[entry.Name] = clickhouseParameter{Parameter: model.Parameter{ParameterEntry: model.ParameterEntry{Name: entry.Name, Value: value}, Type: typ, IsImmutable: immutable, IsDynamic: dynamic}, schema: leaf, file: pd.Spec.FileName}
		}
	}
	return result, nil
}

func typedClickhouseValue(typ model.ParameterType, value any) (any, error) {
	text := fmt.Sprint(value)
	switch typ {
	case model.ParameterTypeInteger:
		return strconv.ParseInt(text, 10, 64)
	case model.ParameterTypeNumber:
		return strconv.ParseFloat(text, 64)
	case model.ParameterTypeBoolean:
		return strconv.ParseBool(text)
	}
	return text, nil
}
