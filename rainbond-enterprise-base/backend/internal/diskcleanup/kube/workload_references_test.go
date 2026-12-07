package kube

import (
	"context"
	"fmt"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDormantWorkloadsProtectRegistryImages(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("reference read attempted write")
		}
		switch r.URL.Path {
		case "/apis/apps/v1/deployments":
			fmt.Fprint(w, `{"metadata":{"resourceVersion":"100"},"items":[{"metadata":{"uid":"dep-uid","name":"scaled-down","namespace":"team"},"spec":{"replicas":0,"template":{"spec":{"containers":[{"name":"app","image":"goodrain.me/app:old"}],"initContainers":[{"name":"init","image":"goodrain.me/init:v1"}]}}}}]}`)
		case "/apis/batch/v1/cronjobs":
			fmt.Fprint(w, `{"metadata":{"resourceVersion":"200"},"items":[{"metadata":{"uid":"cron-uid","name":"nightly","namespace":"team"},"spec":{"suspend":true,"jobTemplate":{"spec":{"template":{"spec":{"containers":[{"name":"app","image":"goodrain.me/nightly:v1"}]}}}}}}]}`)
		default:
			fmt.Fprint(w, `{"metadata":{"resourceVersion":"100"},"items":[]}`)
		}
	}))
	defer server.Close()
	p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
	refs, report := p.workloadReferences(context.Background())
	if report.Status != "ready" || len(refs) != 2 || report.Count == nil || *report.Count != 2 {
		t.Fatal(refs, report)
	}
	rows := []cleanup.Resource{{ID: "image", Category: "registry_unreferenced", Images: []string{"hub:5000/app:old"}}}
	combined := append(rows, refs...)
	linkKnownReferences(combined, map[string]string{"goodrain.me": "hub:5000"})
	if len(combined[0].References) != 1 || combined[0].UsageStatus != "referenced" {
		t.Fatal("scaled-down deployment was missed", combined[0])
	}
	if len(refs[0].Images)+len(refs[1].Images) != 3 {
		t.Fatal("init or suspended cronjob image missing", refs)
	}
}

func TestWorkloadReferenceFailuresNeverClaimCompleteCoverage(t *testing.T) {
	for _, scenario := range []string{"permission", "page-change", "malformed"} {
		t.Run(scenario, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/apis/apps/v1/deployments" {
					fmt.Fprint(w, `{"metadata":{"resourceVersion":"1"},"items":[]}`)
					return
				}
				switch scenario {
				case "permission":
					w.WriteHeader(403)
				case "malformed":
					fmt.Fprint(w, `{"metadata":{"resourceVersion":"1"},"items":[{"metadata":{"uid":"u","name":"x","namespace":"n"},"spec":{}}]}`)
				case "page-change":
					if r.URL.Query().Get("continue") == "" {
						fmt.Fprint(w, `{"metadata":{"resourceVersion":"1","continue":"next"},"items":[]}`)
					} else {
						fmt.Fprint(w, `{"metadata":{"resourceVersion":"2"},"items":[]}`)
					}
				}
			}))
			defer server.Close()
			p := &Provider{region: "r", endpoint: server.URL, client: server.Client()}
			_, report := p.workloadReferences(context.Background())
			if report.Status == "ready" || len(report.FailedScopes) != 1 {
				t.Fatal("failure treated as empty complete inventory", report)
			}
		})
	}
}
