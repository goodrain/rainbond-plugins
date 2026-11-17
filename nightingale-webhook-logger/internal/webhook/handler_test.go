package webhook

import (
	"bytes"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testEvent = `{
  "id": 16,
  "cate": "loki",
  "datasource_id": 1,
  "group_id": 1,
  "group_name": "Default Busi Group",
  "rule_id": 4,
  "rule_name": "rbd-plugins-loki-webhook-test",
  "rule_prod": "logging",
  "severity": 1,
  "prom_for_duration": 0,
  "prom_eval_interval": 30,
  "prom_ql": "sum(count_over_time({namespace=\"rbd-plugins\"}[1m])) > 0",
  "trigger_time": 1708999492,
  "trigger_value": "3",
  "tags_map": {
    "namespace": "rbd-plugins",
    "pod": "alarm-0"
  },
  "annotations": {
    "summary": "Loki webhook validation"
  },
  "is_recovered": false
}`

func TestHealthEndpoint(t *testing.T) {
	handler, _ := newTestHandler(Config{})
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	res := httptest.NewRecorder()

	handler.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", res.Code)
	}
	assertJSONField(t, res.Body.Bytes(), "status", "ok")
}

func TestWebhookAcceptsSingleNightingaleEvent(t *testing.T) {
	handler, logs := newTestHandler(Config{})
	res := postJSON(handler, "/api/v1/webhooks/nightingale", testEvent)

	if res.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", res.Code, res.Body.String())
	}
	response := decodeJSON(t, res.Body.Bytes())
	data := response["data"].(map[string]any)
	if data["accepted"] != float64(1) {
		t.Fatalf("expected one accepted event, got %#v", data["accepted"])
	}
	if data["request_id"] == "" {
		t.Fatal("expected a request_id")
	}

	entries := decodeLogEntries(t, logs.String())
	if len(entries) != 1 {
		t.Fatalf("expected one log entry, got %d", len(entries))
	}
	entry := entries[0]
	assertMapValue(t, entry, "message", "nightingale webhook received")
	assertMapValue(t, entry, "rule_name", "rbd-plugins-loki-webhook-test")
	assertMapValue(t, entry, "cate", "loki")
	assertMapValue(t, entry, "severity", float64(1))
	assertMapValue(t, entry, "trigger_value", "3")
	assertMapValue(t, entry, "is_recovered", false)
	if _, ok := entry["raw_event"]; ok {
		t.Fatal("raw event must not be logged by default")
	}
}

func TestWebhookAcceptsEventArray(t *testing.T) {
	handler, logs := newTestHandler(Config{})
	recovered := strings.Replace(testEvent, `"is_recovered": false`, `"is_recovered": true`, 1)
	res := postJSON(handler, "/api/v1/webhooks/nightingale", "["+testEvent+","+recovered+"]")

	if res.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", res.Code, res.Body.String())
	}
	response := decodeJSON(t, res.Body.Bytes())
	data := response["data"].(map[string]any)
	if data["accepted"] != float64(2) {
		t.Fatalf("expected two accepted events, got %#v", data["accepted"])
	}
	entries := decodeLogEntries(t, logs.String())
	if len(entries) != 2 {
		t.Fatalf("expected two log entries, got %d", len(entries))
	}
	if entries[1]["is_recovered"] != true {
		t.Fatalf("expected recovery event, got %#v", entries[1]["is_recovered"])
	}
}

func TestWebhookCanLogRawEventWhenExplicitlyEnabled(t *testing.T) {
	handler, logs := newTestHandler(Config{LogRawEvent: true})
	res := postJSON(handler, "/api/v1/webhooks/nightingale", testEvent)

	if res.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", res.Code)
	}
	entry := decodeLogEntries(t, logs.String())[0]
	raw, ok := entry["raw_event"].(map[string]any)
	if !ok {
		t.Fatalf("expected raw_event object, got %#v", entry["raw_event"])
	}
	assertMapValue(t, raw, "rule_name", "rbd-plugins-loki-webhook-test")
}

func TestWebhookRejectsInvalidRequests(t *testing.T) {
	tests := []struct {
		name        string
		contentType string
		body        string
		status      int
		code        string
	}{
		{name: "malformed json", contentType: "application/json", body: `{`, status: http.StatusBadRequest, code: "invalid_json"},
		{name: "multiple json values", contentType: "application/json", body: testEvent + `{}`, status: http.StatusBadRequest, code: "invalid_json"},
		{name: "primitive json", contentType: "application/json", body: `"event"`, status: http.StatusUnprocessableEntity, code: "invalid_event"},
		{name: "missing rule identity", contentType: "application/json", body: `{}`, status: http.StatusUnprocessableEntity, code: "invalid_event"},
		{name: "wrong content type", contentType: "text/plain", body: testEvent, status: http.StatusUnsupportedMediaType, code: "unsupported_media_type"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			handler, _ := newTestHandler(Config{})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/nightingale", strings.NewReader(tt.body))
			req.Header.Set("Content-Type", tt.contentType)
			res := httptest.NewRecorder()

			handler.ServeHTTP(res, req)

			if res.Code != tt.status {
				t.Fatalf("expected status %d, got %d: %s", tt.status, res.Code, res.Body.String())
			}
			response := decodeJSON(t, res.Body.Bytes())
			errorBody := response["error"].(map[string]any)
			if errorBody["code"] != tt.code {
				t.Fatalf("expected error code %q, got %#v", tt.code, errorBody["code"])
			}
		})
	}
}

func TestWebhookRejectsOversizedBody(t *testing.T) {
	handler, _ := newTestHandler(Config{MaxBodyBytes: 32})
	res := postJSON(handler, "/api/v1/webhooks/nightingale", testEvent)

	if res.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected status 413, got %d: %s", res.Code, res.Body.String())
	}
}

func TestWebhookRejectsUnsupportedMethod(t *testing.T) {
	handler, _ := newTestHandler(Config{})
	req := httptest.NewRequest(http.MethodGet, "/api/v1/webhooks/nightingale", nil)
	res := httptest.NewRecorder()

	handler.ServeHTTP(res, req)

	if res.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected status 405, got %d", res.Code)
	}
	if res.Header().Get("Allow") != http.MethodPost {
		t.Fatalf("expected Allow: POST, got %q", res.Header().Get("Allow"))
	}
}

func TestWebhookOptionalTokenAuthentication(t *testing.T) {
	const token = "test-only-token"
	handler, logs := newTestHandler(Config{Token: token})

	missing := postJSON(handler, "/api/v1/webhooks/nightingale", testEvent)
	if missing.Code != http.StatusUnauthorized {
		t.Fatalf("expected missing token to return 401, got %d", missing.Code)
	}

	queryAuth := postJSON(handler, "/api/v1/webhooks/nightingale?token="+token, testEvent)
	if queryAuth.Code != http.StatusOK {
		t.Fatalf("expected query token to be accepted, got %d: %s", queryAuth.Code, queryAuth.Body.String())
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/nightingale", strings.NewReader(testEvent))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Webhook-Token", token)
	headerAuth := httptest.NewRecorder()
	handler.ServeHTTP(headerAuth, req)
	if headerAuth.Code != http.StatusOK {
		t.Fatalf("expected header token to be accepted, got %d: %s", headerAuth.Code, headerAuth.Body.String())
	}

	if strings.Contains(logs.String(), token) {
		t.Fatal("webhook token must never be logged")
	}
}

func TestWebhookLimitsBatchSize(t *testing.T) {
	handler, _ := newTestHandler(Config{MaxEvents: 1})
	res := postJSON(handler, "/api/v1/webhooks/nightingale", "["+testEvent+","+testEvent+"]")

	if res.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected status 422, got %d: %s", res.Code, res.Body.String())
	}
	response := decodeJSON(t, res.Body.Bytes())
	errorBody := response["error"].(map[string]any)
	if errorBody["code"] != "too_many_events" {
		t.Fatalf("expected too_many_events, got %#v", errorBody["code"])
	}
}

func newTestHandler(overrides Config) (http.Handler, *bytes.Buffer) {
	var logs bytes.Buffer
	overrides.Logger = log.New(&logs, "", 0)
	return NewHandler(overrides), &logs
}

func postJSON(handler http.Handler, target, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	return res
}

func decodeJSON(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("decode JSON: %v; body=%s", err, body)
	}
	return decoded
}

func decodeLogEntries(t *testing.T, output string) []map[string]any {
	t.Helper()
	lines := strings.Split(strings.TrimSpace(output), "\n")
	entries := make([]map[string]any, 0, len(lines))
	for _, line := range lines {
		if line == "" {
			continue
		}
		entries = append(entries, decodeJSON(t, []byte(line)))
	}
	return entries
}

func assertJSONField(t *testing.T, body []byte, key string, want any) {
	t.Helper()
	assertMapValue(t, decodeJSON(t, body), key, want)
}

func assertMapValue(t *testing.T, values map[string]any, key string, want any) {
	t.Helper()
	if values[key] != want {
		t.Fatalf("expected %s=%#v, got %#v", key, want, values[key])
	}
}
