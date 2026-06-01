package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-vm/backend/internal/model"
)

func TestVMMonitorRejectsUnknownMetricKey(t *testing.T) {
	svc := NewVMMonitorService(VMMonitorServiceConfig{})

	_, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "unknown_metric",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err == nil {
		t.Fatal("expected unknown metric key to fail")
	}
}

func TestVMMonitorDefaultsToMonitorServiceInRBDSystem(t *testing.T) {
	svc := NewVMMonitorService(VMMonitorServiceConfig{})
	if svc.prometheusURL != "http://rbd-monitor.rbd-system.svc.cluster.local:9999" {
		t.Fatalf("unexpected default prometheus url %q", svc.prometheusURL)
	}
}

func TestVMMonitorBuildsPrometheusQueryFromServiceAlias(t *testing.T) {
	var capturedQuery string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedQuery = r.URL.Query().Get("query")
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result:     []prometheusMatrixResult{},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	_, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "cpu_usage",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if !strings.Contains(capturedQuery, `kubernetes_vmi_label_service_alias="demo-vm"`) {
		t.Fatalf("expected service_alias label in query, got %q", capturedQuery)
	}
	if !strings.Contains(capturedQuery, "kubevirt_vmi_cpu_usage_seconds_total") {
		t.Fatalf("expected cpu metric in query, got %q", capturedQuery)
	}
}

func TestVMMonitorFallsBackToBaseMemoryMetricsWhenRecordingRuleReturnsNoData(t *testing.T) {
	var capturedQueries []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query().Get("query")
		capturedQueries = append(capturedQueries, query)

		switch {
		case strings.Contains(query, "vmi:kubevirt_vmi_memory_used_bytes:sum"):
			writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
				Status: "success",
				Data: prometheusQueryRangeData{
					ResultType: "matrix",
					Result:     []prometheusMatrixResult{},
				},
			})
		case strings.Contains(query, "kubevirt_vmi_memory_available_bytes") &&
			strings.Contains(query, "kubevirt_vmi_memory_usable_bytes"):
			writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
				Status: "success",
				Data: prometheusQueryRangeData{
					ResultType: "matrix",
					Result: []prometheusMatrixResult{
						{
							Metric: map[string]string{
								"name": "demo-vmi",
							},
							Values: [][2]any{
								{float64(1713582000), "1048576"},
							},
						},
					},
				},
			})
		default:
			t.Fatalf("unexpected query %q", query)
		}
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	resp, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "memory_used",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if len(capturedQueries) != 2 {
		t.Fatalf("expected fallback query to run, got %d queries", len(capturedQueries))
	}
	if !strings.Contains(capturedQueries[0], "vmi:kubevirt_vmi_memory_used_bytes:sum") {
		t.Fatalf("expected recording rule query first, got %q", capturedQueries[0])
	}
	if !strings.Contains(capturedQueries[1], "kubevirt_vmi_memory_available_bytes") ||
		!strings.Contains(capturedQueries[1], "kubevirt_vmi_memory_usable_bytes") {
		t.Fatalf("expected base memory metrics in fallback query, got %q", capturedQueries[1])
	}
	if len(resp.Series) != 1 {
		t.Fatalf("expected one series from fallback query, got %#v", resp.Series)
	}
	if got := resp.Series[0].Points[0][1]; got != 1048576 {
		t.Fatalf("expected fallback memory value, got %#v", resp.Series[0].Points)
	}
}

func TestVMMonitorNormalizesPrometheusMatrix(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result: []prometheusMatrixResult{
					{
						Metric: map[string]string{
							"name": "demo-vmi",
						},
						Values: [][2]any{
							{float64(1713582000), "0.12"},
							{float64(1713582060), "0.15"},
						},
					},
				},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	resp, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "cpu_usage",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if resp.MetricKey != "cpu_usage" {
		t.Fatalf("expected metric key cpu_usage, got %q", resp.MetricKey)
	}
	if resp.Title == "" {
		t.Fatal("expected title to be set")
	}
	if len(resp.Series) != 1 {
		t.Fatalf("expected one series, got %#v", resp.Series)
	}
	if resp.Series[0].Name != "demo-vmi" {
		t.Fatalf("expected series name demo-vmi, got %#v", resp.Series[0])
	}
	if len(resp.Series[0].Points) != 2 {
		t.Fatalf("expected two points, got %#v", resp.Series[0].Points)
	}
	if resp.Series[0].Points[0][0] != 1713582000 || resp.Series[0].Points[0][1] != 0.12 {
		t.Fatalf("unexpected first point %#v", resp.Series[0].Points[0])
	}
}

func TestVMMonitorMergesDuplicateMemorySeriesByVMName(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result: []prometheusMatrixResult{
					{
						Metric: map[string]string{
							"name":      "windows-test",
							"namespace": "default",
							"container": "virt-handler",
							"node":      "node-a",
						},
						Values: [][2]any{
							{float64(1713582000), "1610612736"},
							{float64(1713582060), "1621098496"},
						},
					},
					{
						Metric: map[string]string{
							"name":      "windows-test",
							"namespace": "default",
							"container": "virt-handler",
							"node":      "node-b",
						},
						Values: [][2]any{
							{float64(1713582120), "1509949440"},
							{float64(1713582180), "1518338048"},
						},
					},
				},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	resp, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "windows-test",
		MetricKey:    "memory_used",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if len(resp.Series) != 1 {
		t.Fatalf("expected duplicate memory series to merge into one, got %#v", resp.Series)
	}
	if resp.Series[0].Name != "windows-test" {
		t.Fatalf("expected merged series name windows-test, got %#v", resp.Series[0])
	}
	if len(resp.Series[0].Points) != 4 {
		t.Fatalf("expected merged points from both source series, got %#v", resp.Series[0].Points)
	}
	expected := [][2]float64{
		{1713582000, 1610612736},
		{1713582060, 1621098496},
		{1713582120, 1509949440},
		{1713582180, 1518338048},
	}
	for index, point := range expected {
		if resp.Series[0].Points[index] != point {
			t.Fatalf("unexpected merged point at %d: got %#v want %#v", index, resp.Series[0].Points[index], point)
		}
	}
}

func TestVMMonitorFormatsFilesystemSeriesForWindowsVolumes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result: []prometheusMatrixResult{
					{
						Metric: map[string]string{
							"name":             "wintest-win",
							"disk_name":        `\\?\Volume{e5ae622d-57db-11f1-8fc5-806e6f6e6963}\`,
							"file_system_type": "CDFS",
							"mount_point":      `D:\`,
						},
						Values: [][2]any{
							{float64(1713582000), "789645312"},
						},
					},
					{
						Metric: map[string]string{
							"name":             "wintest-win",
							"disk_name":        `\\?\Volume{2a1fedb0-0000-0000-0000-300300000000}\`,
							"file_system_type": "NTFS",
							"mount_point":      `C:\`,
						},
						Values: [][2]any{
							{float64(1713582000), "21988859904"},
						},
					},
					{
						Metric: map[string]string{
							"name":             "wintest-win",
							"disk_name":        `\\?\Volume{2a1fedb0-0000-0000-0000-100000000000}\`,
							"file_system_type": "NTFS",
							"mount_point":      "System Reserved",
						},
						Values: [][2]any{
							{float64(1713582000), "0"},
						},
					},
				},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	resp, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "filesystem_used_bytes",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if len(resp.Series) != 1 {
		t.Fatalf("expected only the C drive series, got %#v", resp.Series)
	}
	if resp.Series[0].Name != "C盘" {
		t.Fatalf("expected Windows drive label C盘, got %#v", resp.Series[0])
	}
	if got := resp.Series[0].Points[0][1]; got != 21988859904 {
		t.Fatalf("expected C drive used bytes, got %#v", resp.Series[0].Points)
	}
}

func TestVMMonitorFiltersFilesystemQueryToReadableGuestVolumes(t *testing.T) {
	var capturedQuery string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedQuery = r.URL.Query().Get("query")
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result:     []prometheusMatrixResult{},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	_, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "filesystem_usage_percent",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if !strings.Contains(capturedQuery, `mount_point=~".+"`) {
		t.Fatalf("expected filesystem query to require mount_point, got %q", capturedQuery)
	}
	if !strings.Contains(capturedQuery, `mount_point!="System Reserved"`) {
		t.Fatalf("expected filesystem query to hide Windows reserved partitions, got %q", capturedQuery)
	}
	if !strings.Contains(capturedQuery, `file_system_type!~"`) ||
		!strings.Contains(capturedQuery, `[cC][dD][fF][sS]`) ||
		!strings.Contains(capturedQuery, `[uU][dD][fF]`) ||
		!strings.Contains(capturedQuery, `[iI][sS][oO]9660`) {
		t.Fatalf("expected filesystem query to hide optical media filesystems, got %q", capturedQuery)
	}
}

func TestVMMonitorFiltersInternalHelperDisksFromStorageQueries(t *testing.T) {
	var capturedQuery string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		capturedQuery = r.URL.Query().Get("query")
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result:     []prometheusMatrixResult{},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	_, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "storage_write_bytes",
		Start:        1713582000,
		End:          1713585600,
		Step:         "60s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if !strings.Contains(capturedQuery, `drive!~"`) {
		t.Fatalf("expected storage query to exclude helper disks, got %q", capturedQuery)
	}
	if !strings.Contains(capturedQuery, `rainbond-env`) {
		t.Fatalf("expected storage query to exclude rainbond env disk, got %q", capturedQuery)
	}
	if !strings.Contains(capturedQuery, `vm-cfg-.*`) {
		t.Fatalf("expected storage query to exclude vm config disks, got %q", capturedQuery)
	}
}

func writePrometheusSuccess(t *testing.T, w http.ResponseWriter, payload prometheusQueryRangeResponse) {
	t.Helper()
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		t.Fatalf("encode prometheus response: %v", err)
	}
}

func TestVMMonitorEncodesQueryRangeParameters(t *testing.T) {
	var captured url.Values
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		captured = r.URL.Query()
		writePrometheusSuccess(t, w, prometheusQueryRangeResponse{
			Status: "success",
			Data: prometheusQueryRangeData{
				ResultType: "matrix",
				Result:     []prometheusMatrixResult{},
			},
		})
	}))
	defer server.Close()

	svc := NewVMMonitorService(VMMonitorServiceConfig{
		PrometheusURL: server.URL,
		HTTPClient:    server.Client(),
	})

	_, err := svc.QueryRange(context.Background(), model.VMMonitorQueryRangeRequest{
		ServiceAlias: "demo-vm",
		MetricKey:    "network_receive",
		Start:        1713582000,
		End:          1713585600,
		Step:         "30s",
	})
	if err != nil {
		t.Fatalf("query range: %v", err)
	}

	if captured.Get("start") != "1713582000" {
		t.Fatalf("expected start to be encoded, got %#v", captured)
	}
	if captured.Get("end") != "1713585600" {
		t.Fatalf("expected end to be encoded, got %#v", captured)
	}
	if captured.Get("step") != "30s" {
		t.Fatalf("expected step to be encoded, got %#v", captured)
	}
}
