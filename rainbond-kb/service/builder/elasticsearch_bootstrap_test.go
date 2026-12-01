package builder

import (
	"bytes"
	"fmt"
	"os"
	"strings"
	"testing"
	"text/template"

	"github.com/stretchr/testify/require"
	utilversion "k8s.io/apimachinery/pkg/util/version"
	"sigs.k8s.io/yaml"
)

// Templates are verbatim from kubeblocks-addons v1.0.1, commit
// 42a57c9fa07d350cfa9cdb93c2e32d0c27ff58f3, addons/elasticsearch/configs.
func TestElasticsearchCombinedBootstrapAndRestoreNames(t *testing.T) {
	for _, major := range []string{"7", "8"} {
		for _, replicas := range []int32{3, 7} {
			input := newTestClusterInput("elasticsearch")
			input.Version, input.Replicas = map[string]string{"7": "7.10.1", "8": "8.15.5"}[major], replicas
			cluster, err := (&Engine{Type: "elasticsearch"}).BuildCluster(input)
			require.NoError(t, err)
			component := cluster.Spec.ComponentSpecs[0]
			require.Equal(t, "elasticsearch-"+major, component.ComponentDef, "dedicated master/data definitions must not be selected")
			require.Len(t, component.Configs, 1)
			variables := map[string]any{
				"CLUSTER_NAME": "source-cluster", "CLUSTER_NAMESPACE": "team", "ELASTICSEARCH_ROLES": "master,data", "TLS_ENABLED": "false",
				"ALL_CMP_REPLICA_LIST": "mdit:source-node", "ALL_CMP_REPLICA_FQDN": "mdit:source-node.team.svc",
			}
			for key, value := range component.Configs[0].Variables {
				variables[key] = value
			}
			data, err := os.ReadFile("testdata/elasticsearch-" + major + ".yml.tpl")
			require.NoError(t, err)
			functions := template.FuncMap{
				"splitList":  func(separator, value string) []string { return strings.Split(value, separator) },
				"hasPrefix":  func(prefix, value string) bool { return strings.HasPrefix(value, prefix) },
				"trimPrefix": func(prefix, value string) string { return strings.TrimPrefix(value, prefix) },
				"semverCompare": func(constraint, value string) (bool, error) {
					if !strings.HasPrefix(constraint, "<") {
						return false, fmt.Errorf("unexpected upstream version constraint: %s", constraint)
					}
					parsed, err := utilversion.ParseGeneric(value)
					if err != nil {
						return false, err
					}
					threshold, err := utilversion.ParseGeneric(strings.TrimPrefix(constraint, "<"))
					if err != nil {
						return false, err
					}
					return parsed.LessThan(threshold), nil
				},
			}
			tpl, err := template.New("upstream").Option("missingkey=error").Funcs(functions).Parse(string(data))
			require.NoError(t, err)
			var rendered bytes.Buffer
			require.NoError(t, tpl.Execute(&rendered, variables))
			for _, name := range []string{"source-cluster", "restored-cluster"} {
				expanded := os.Expand(rendered.String(), func(key string) string {
					return map[string]string{"CLUSTER_NAME": name, "CLUSTER_NAMESPACE": "team"}[key]
				})
				var config struct {
					Cluster struct {
						Masters []string `json:"initial_master_nodes"`
					} `json:"cluster"`
					Discovery struct {
						Seeds []string `json:"seed_hosts"`
					} `json:"discovery"`
					Node struct {
						Roles []string `json:"roles"`
					} `json:"node"`
				}
				require.NoError(t, yaml.Unmarshal([]byte(expanded), &config))
				require.Len(t, config.Cluster.Masters, int(replicas))
				require.Len(t, config.Discovery.Seeds, int(replicas))
				require.Equal(t, name+"-mdit-0", config.Cluster.Masters[0])
				require.Equal(t, name+"-mdit-0."+name+"-mdit-headless.team.svc", config.Discovery.Seeds[0])
				require.ElementsMatch(t, []string{"master", "data", "ingest", "transform"}, config.Node.Roles)
			}
		}
	}
}
