package coretransport

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestConsoleBridgeBindsRequestAndDropsOtherCredentials(t *testing.T) {
	key := []byte(strings.Repeat("fixture", 8))
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/console/cleanup/internal/coordination/e/r" || r.Method != "POST" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("wrong destination or leaked credentials")
		}
		raw, _ := io.ReadAll(r.Body)
		sum := sha256.Sum256(raw)
		payload := strings.Join([]string{"cleanup-coordination-v1", "POST", r.URL.RequestURI(), "e", "r", r.Header.Get("X-Cleanup-Coordination-Time"), hex.EncodeToString(sum[:])}, "\n")
		mac := hmac.New(sha256.New, key)
		mac.Write([]byte(payload))
		if r.Header.Get("X-Cleanup-Coordination-Signature") != hex.EncodeToString(mac.Sum(nil)) {
			t.Error("signature mismatch")
		}
		var body struct {
			Path string `json:"path"`
			Body string `json:"body"`
		}
		json.Unmarshal(raw, &body)
		if body.Path != "/v2/cleanup/stores/discover" || body.Body != "{}" {
			t.Error("request changed")
		}
		w.Write([]byte(`{"bean":{"protocol":1,"recorded":true}}`))
	}))
	defer server.Close()
	transport, err := NewConsole(server.URL, Console{Enterprise: "e", Region: "r", Key: key}, http.DefaultTransport)
	if err != nil {
		t.Fatal(err)
	}
	request, _ := http.NewRequest("POST", server.URL+"/v2/cleanup/stores/discover", strings.NewReader("{}"))
	request.Header.Set("Authorization", "Token caller-claim")
	request.Header.Set("Cookie", "browser-cookie")
	response, err := (&http.Client{Transport: transport}).Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if calls != 1 {
		t.Fatal(calls)
	}
	for _, path := range []string{"/v2/tenants/private", "/v2/cleanup/../tenants/private"} {
		req, _ := http.NewRequest("POST", server.URL+path, bytes.NewReader([]byte("{}")))
		if _, err := transport.RoundTrip(req); err == nil {
			t.Fatal("unrelated path forwarded")
		}
	}
	if calls != 1 {
		t.Fatal("unexpected forwarding")
	}
}
