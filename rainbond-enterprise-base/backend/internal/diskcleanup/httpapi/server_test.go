package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestAuthAndInput(t *testing.T) {
	e, _ := cleanup.NewEngine(cleanup.NewFixtureProvider(), "")
	handler := New(e, func(r *http.Request) bool { return r.Header.Get("X-Test-Authorized") == "yes" })
	for _, tc := range []struct {
		method, path, body string
		auth               bool
		want               int
	}{
		{"GET", "/api/v1/clusters", "", false, 403},
		{"POST", "/api/v1/clusters/prod/gc/plans", `{}`, false, 403},
		{"POST", "/api/v1/clusters/prod/gc/plans", `{"target":"other"}`, true, 400},
		{"POST", "/api/v1/clusters/prod/gc/jobs", `{"planId":"p","planHash":"h","confirmed":false}`, true, 400},
		{"POST", "/api/v1/clusters/prod/gc/jobs", `{"planId":"p","planHash":"h","confirmed":true,"target":"other"}`, true, 400},
		{"POST", "/api/v1/clusters/prod/gc/jobs/old/resume", `{}`, false, 403},
		{"GET", "/api/v1/clusters", "", true, 200},
		{"GET", "/api/v1/clusters/missing/overview", "", true, 404},
		{"PUT", "/api/v1/clusters/prod/policies/rollbacks", `{"revision":1,"rule":{"keepCount":0,"idleDays":14}}`, true, 400},
		{"PUT", "/api/v1/clusters/prod/policies/rollbacks", `{"revision":1,"rule":{"keepCount":3,"idleDays":14},"unexpected":true}`, true, 400},
		{"PUT", "/api/v1/clusters/prod/policies/rollbacks", `{"revision":1,"rule":{"keepCount":3,"idleDays":14}} {}`, true, 400},
		{"DELETE", "/api/v1/clusters", "", true, 405},
		{"POST", "/api/v1/clusters/prod/tasks/old/resume", `{}`, false, 403},
		{"POST", "/api/v1/clusters/prod/tasks/old/resume", `{"target":"replacement"}`, true, 400},
		{"POST", "/api/v1/clusters/prod/tasks/old/resume", `{}`, true, 422},
		{"POST", "/api/v1/clusters/prod/tasks/old/verify", `{}`, false, 403},
		{"POST", "/api/v1/clusters/prod/tasks/old/verify", `{"target":"http://other.invalid"}`, true, 400},
		{"POST", "/api/v1/clusters/prod/tasks/old/verify", `{}`, true, 404},
	} {
		r := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
		if tc.auth {
			r.Header.Set("X-Test-Authorized", "yes")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("%s %s: %d != %d: %s", tc.method, tc.path, w.Code, tc.want, w.Body)
		}
	}
}

type operationProvider struct {
	*cleanup.FixtureProvider
	allowDelete bool
}

func (p *operationProvider) CheckOperation(_ context.Context, cluster, category, operation string) error {
	if cluster != "prod" {
		return cleanup.ErrNotFound
	}
	if operation == cleanup.OperationConfigure && category == "logs" {
		return nil
	}
	if operation == cleanup.OperationDelete && p.allowDelete {
		return nil
	}
	return cleanup.ErrUnsupported
}
func TestOperationCapabilitiesEnforcedAtHTTPBoundary(t *testing.T) {
	p := &operationProvider{FixtureProvider: cleanup.NewFixtureProvider(), allowDelete: true}
	e, err := cleanup.NewEngine(p, "")
	if err != nil {
		t.Fatal(err)
	}
	s, err := e.Scan(context.Background(), "prod")
	if err != nil {
		t.Fatal(err)
	}
	plan, err := e.Plan(context.Background(), "prod", s.ID, []string{"image-a"})
	if err != nil {
		t.Fatal(err)
	}
	q, err := cleanup.NewQueue(e, "")
	if err != nil {
		t.Fatal(err)
	}
	p.allowDelete = false
	h := New(e, func(*http.Request) bool { return true }, q)
	for _, tc := range []struct {
		method, path string
		body         any
		want         int
	}{
		{"POST", "tasks", map[string]string{"planId": plan.ID, "planHash": plan.Hash}, 422},
		{"POST", "plans", map[string]any{"scanId": s.ID, "selectedIds": []string{"image-a"}}, 422},
		{"PUT", "policies/rollbacks", map[string]any{"revision": 1, "rule": cleanup.Rule{KeepCount: 3, IdleDays: 14}}, 422},
		{"PUT", "policies/logs", map[string]any{"revision": 1, "rule": cleanup.Rule{RetentionDays: 31}}, 200},
	} {
		b, err := json.Marshal(tc.body)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(tc.method, "/api/v1/clusters/prod/"+tc.path, bytes.NewReader(b))
		r.Header.Set("Idempotency-Key", "capability-test")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("%s: got %d, want %d", tc.path, w.Code, tc.want)
		}
	}
	if job, err := q.Latest("prod"); err != nil || job != nil {
		t.Fatal("unsupported request entered queue", err)
	}
}

func TestAsyncScanHTTPReturnsAcceptedAndRestorableJob(t *testing.T) {
	e, _ := cleanup.NewEngine(cleanup.NewFixtureProvider(), "")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	queue, err := cleanup.NewQueue(e, "")
	if err != nil {
		t.Fatal(err)
	}
	go queue.Run(ctx)
	h := New(e, func(*http.Request) bool { return true }, queue)
	req := httptest.NewRequest("POST", "/api/v1/clusters/prod/scans", bytes.NewBufferString("{}"))
	req.Header.Set("Idempotency-Key", "async-scan")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 202 {
		t.Fatal(w.Code, w.Body.String())
	}
	var result struct {
		Data cleanup.Job `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		get := httptest.NewRequest("GET", "/api/v1/clusters/prod/jobs/"+result.Data.ID, nil)
		got := httptest.NewRecorder()
		h.ServeHTTP(got, get)
		if got.Code != 200 {
			t.Fatal(got.Code)
		}
		var value struct {
			Data cleanup.Job `json:"data"`
		}
		json.Unmarshal(got.Body.Bytes(), &value)
		if value.Data.State == "succeeded" {
			if value.Data.Scan == nil || len(value.Data.Scan.Items) != 8 {
				t.Fatal(value.Data)
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("async scan did not finish")
}
