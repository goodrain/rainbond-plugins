package coordinator

import (
	"encoding/xml"
	"fmt"
	"io"
	"sort"
	"strings"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/engine"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/model"
)

type Engine struct {
	Coordinator
	Type string
}

func (c *Engine) TargetPort() int { return engine.Profiles[c.Type].Ports[0].Port }
func (c *Engine) GetSecretName(cluster string) string {
	p := engine.Profiles[c.Type]
	if p.Account == "" {
		return ""
	}
	return fmt.Sprintf("%s-%s-account-%s", cluster, p.Component, p.Account)
}
func (c *Engine) GetBackupMethod() string { return engine.Profiles[c.Type].BackupMethod }
func (c *Engine) GetParametersConfigMap(cluster string) *string {
	p := engine.Profiles[c.Type]
	if !p.Capabilities.Parameters {
		return nil
	}
	name := fmt.Sprintf("%s-%s-%s", cluster, p.Component, p.ConfigName)
	return &name
}
func (c *Engine) ParseParameters(data map[string]string) ([]model.ParameterEntry, error) {
	entries := map[string]any{}
	if c.Type == "kafka" {
		for _, line := range strings.Split(data["server.properties"], "\n") {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "!") {
				continue
			}
			if key, value, ok := strings.Cut(line, "="); ok {
				entries[strings.TrimSpace(key)] = strings.TrimSpace(value)
			}
		}
	} else if c.Type == "clickhouse" {
		for _, key := range []string{"00_default_overrides.xml", "user.xml"} {
			d := xml.NewDecoder(strings.NewReader(data[key]))
			var path []string
			for {
				token, err := d.Token()
				if err == io.EOF {
					break
				}
				if err != nil {
					return nil, fmt.Errorf("parse %s: %w", key, err)
				}
				switch value := token.(type) {
				case xml.StartElement:
					path = append(path, value.Name.Local)
				case xml.EndElement:
					if len(path) > 0 {
						path = path[:len(path)-1]
					}
				case xml.CharData:
					if text := strings.TrimSpace(string(value)); text != "" && len(path) > 1 {
						entries[strings.Join(path[1:], ".")] = text
					}
				}
			}
		}
	}
	keys := make([]string, 0, len(entries))
	for key := range entries {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	result := make([]model.ParameterEntry, 0, len(entries))
	for _, key := range keys {
		result = append(result, model.ParameterEntry{Name: key, Value: entries[key]})
	}
	return result, nil
}
