// Package platformcli consumes the existing authorized RainSkills read client.
// No runtime state or browser credentials are copied into the plugin.
package platformcli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
)

var ErrRead = errors.New("authorized platform read unavailable")
var ErrSourcePartial = errors.New("platform source is unavailable or truncated")
var ErrAuthorization = errors.New("platform authorization unavailable")

// Explicit allowlist: some tools named get/list can synchronize business state.
// In particular, rollback-record listing and arbitrary exec are not used here.
var allowedTools = map[string]bool{
	"rainbond_query_regions":              true,
	"rainbond_query_region_nodes":         true,
	"rainbond_get_region_node_detail":     true,
	"rainbond_query_local_app_models":     true,
	"rainbond_query_apps":                 true,
	"rainbond_query_components":           true,
	"rainbond_get_component_pods":         true,
	"rainbond_get_pod_detail":             true,
	"rainbond_list_app_version_snapshots": true,
}

type Reader interface {
	Read(context.Context, string, map[string]any, any) error
}
type CommandReader struct{ Node, Launcher string }
type boundedOutput struct {
	bytes.Buffer
	limit int
}

func (b *boundedOutput) Write(data []byte) (int, error) {
	if b.Len()+len(data) > b.limit {
		return 0, ErrRead
	}
	return b.Buffer.Write(data)
}

func (c CommandReader) Read(ctx context.Context, tool string, args map[string]any, out any) error {
	if !allowedTools[tool] {
		return ErrRead
	}
	input, err := json.Marshal(args)
	if err != nil {
		return ErrRead
	}
	cmd := exec.CommandContext(ctx, c.Node, c.Launcher, "read", tool, "--input", "-", "--skill-id", "rainbond-platform-query")
	cmd.Stdin = bytes.NewReader(input)
	stdout := &boundedOutput{limit: 16 << 20}
	stderr := &boundedOutput{limit: 64 << 10}
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			// RainSkills CLI contract: 3=config/auth, 4=transport, 5=tool failure.
			if exit.ExitCode() == 3 || authStatus(stderr.Bytes()) {
				return ErrAuthorization
			}
			if exit.ExitCode() == 4 || exit.ExitCode() == 5 {
				return ErrSourcePartial
			}
		}
		return ErrRead
	} // Never log upstream output or credential context.
	var envelope struct {
		Truncated bool `json:"truncated"`
	}
	if json.Unmarshal(stdout.Bytes(), &envelope) == nil && envelope.Truncated {
		return ErrSourcePartial
	}
	if json.Unmarshal(stdout.Bytes(), out) != nil {
		return ErrSourcePartial
	}
	return nil
}

func authStatus(data []byte) bool {
	for _, line := range bytes.Split(data, []byte("\n")) {
		var value map[string]json.RawMessage
		if json.Unmarshal(line, &value) != nil {
			continue
		}
		for _, key := range []string{"status_code", "status", "code", "error_code"} {
			v := string(bytes.Trim(value[key], "\" \t\r\n"))
			if v == "401" || v == "403" {
				return true
			}
		}
	}
	return false
}
