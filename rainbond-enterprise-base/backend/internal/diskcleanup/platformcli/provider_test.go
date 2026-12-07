package platformcli

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type fakeReader struct{ calls []string }

func (f *fakeReader) Read(_ context.Context, tool string, args map[string]any, out any) error {
	f.calls = append(f.calls, tool)
	responses := map[string]string{
		"rainbond_query_regions":              `{"items":[{"region_name":"r","region_alias":"Actual cluster"}],"total":1}`,
		"rainbond_query_region_nodes":         `{"region_name":"r","nodes":[{"name":"actual-node"}],"total":1}`,
		"rainbond_get_region_node_detail":     `{"name":"actual-node","cap_root_partition":150,"req_root_partition":120,"cap_docker_partition":150,"req_docker_partition":120}`,
		"rainbond_query_local_app_models":     `{"items":[{"app_id":"model","app_name":"Actual template","versions_info":[{"version":"v1"}]}],"total":1}`,
		"rainbond_query_app_model_versions":   `{"items":[{"ID":10,"version":"v1","app_template":"do-not-export"}],"total":1}`,
		"rainbond_query_apps":                 `{"items":[{"app_id":2,"app_name":"Actual app","team_name":"team","region_name":"r"}],"total":1}`,
		"rainbond_query_components":           `{"items":[{"service_id":"component","service_cname":"Web","service_region":"r"}],"total":1}`,
		"rainbond_get_component_pods":         `{"items":[{"pod_name":"actual-pod"}],"total":1}`,
		"rainbond_get_pod_detail":             `{"name":"actual-pod","node":"actual-node","namespace":"team","version":"build-v1","containers":[{"image":"registry/app:v1","state":"Running","container_name":"web","env":"do-not-export"}]}`,
		"rainbond_list_app_version_snapshots": `{"items":[{"version_id":20,"version":"snapshot-v1"}],"total":1}`,
	}
	value, ok := responses[tool]
	if !ok {
		return errors.New("unexpected tool")
	}
	return json.Unmarshal([]byte(value), out)
}

func TestPlatformReaderUsesActualMetricsAndProtectedInventory(t *testing.T) {
	reader := &fakeReader{}
	p := &Provider{reader: reader, enterprise: "e", region: "r"}
	clusters, err := p.Clusters(context.Background())
	if err != nil || len(clusters) != 1 || clusters[0].Name != "Actual cluster" {
		t.Fatal(clusters, err)
	}
	o, err := p.Overview(context.Background(), "r")
	if err != nil || o.CapacityBytes == nil || *o.CapacityBytes != 150<<30 || o.UsedBytes != 120<<30 || o.AvailableBytes == nil || *o.AvailableBytes != 30<<30 {
		t.Fatal("metrics were fabricated or root/imagefs counted twice", o, err)
	}
	rows, err := p.Inventory(context.Background(), "r")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 4 {
		t.Fatal("missing actual template/snapshot/image/deployment", len(rows))
	}
	for _, row := range rows {
		if row.Selectable() || row.UnusedSince != nil {
			t.Fatal("platform listing authorized deletion")
		}
	}
	encoded, _ := json.Marshal(rows)
	if strings.Contains(string(encoded), "do-not-export") {
		t.Fatal("raw configuration leaked")
	}
	if err := p.CheckOperation(context.Background(), "r", "logs", cleanup.OperationConfigure); !errors.Is(err, cleanup.ErrUnsupported) {
		t.Fatal("readonly source permits native policy writes")
	}
	for _, tool := range reader.calls {
		if !allowedTools[tool] {
			t.Fatal("non-allowlisted operation")
		}
	}
}

func TestCommandReaderRejectsMutationsBeforeStartingProcess(t *testing.T) {
	c := CommandReader{Node: "must-not-run", Launcher: "must-not-run"}
	var out any
	if err := c.Read(context.Background(), "rainbond_exec", nil, &out); err == nil {
		t.Fatal("arbitrary execution permitted")
	}
}

func TestTemplateScanDoesNotFetchFullConfiguration(t *testing.T) {
	reader := &fakeReader{}
	p := &Provider{reader: reader, enterprise: "e", region: "r"}
	if _, err := p.Inventory(context.Background(), "r"); err != nil {
		t.Fatal(err)
	}
	for _, tool := range reader.calls {
		if tool == "rainbond_query_app_model_versions" {
			t.Fatal("read-only inventory unnecessarily requested full template configuration")
		}
	}
}

type failingSnapshotReader struct {
	base    *fakeReader
	failure error
}

func (f failingSnapshotReader) Read(ctx context.Context, tool string, args map[string]any, out any) error {
	if tool == "rainbond_list_app_version_snapshots" {
		return f.failure
	}
	return f.base.Read(ctx, tool, args, out)
}
func TestPartialSourceKeepsOtherRealResources(t *testing.T) {
	base := &fakeReader{}
	p := &Provider{reader: failingSnapshotReader{base: base, failure: ErrSourcePartial}, enterprise: "e", region: "r"}
	rows, err := p.Inventory(context.Background(), "r")
	if err != nil || len(rows) != 3 {
		t.Fatal("partial source discarded valid resources", len(rows), err)
	}
	for _, s := range p.reports {
		if s.Source == "platform_snapshots" && len(s.FailedScopes) != 1 {
			t.Fatal("missing coverage error")
		}
	}
}
func TestAuthorizationFailureStopsFurtherReads(t *testing.T) {
	base := &fakeReader{}
	p := &Provider{reader: failingSnapshotReader{base: base, failure: ErrAuthorization}, enterprise: "e", region: "r"}
	if _, err := p.Inventory(context.Background(), "r"); !errors.Is(err, ErrAuthorization) {
		t.Fatal("authorization failure swallowed", err)
	}
	for _, tool := range base.calls {
		if tool == "rainbond_query_components" {
			t.Fatal("continued after denied authorization")
		}
	}
}
func TestAuthorizationStatusDoesNotDependOnErrorText(t *testing.T) {
	if !authStatus([]byte("{\"warning\":\"transport\"}\n{\"status_code\":403}")) {
		t.Fatal("403 not detected")
	}
	if authStatus([]byte(`{"status_code":404}`)) {
		t.Fatal("404 treated as credential failure")
	}
}

func TestImageProjectionRejectsCredentialURLs(t *testing.T) {
	for _, value := range []string{"", "https://do-not-export@example.invalid/image", "name with spaces", "name@unverified"} {
		if safeImageReference(value) {
			t.Fatal("unsafe image string accepted")
		}
	}
	if !safeImageReference("registry.example:5000/team/app:v1") {
		t.Fatal("valid image rejected")
	}
}
