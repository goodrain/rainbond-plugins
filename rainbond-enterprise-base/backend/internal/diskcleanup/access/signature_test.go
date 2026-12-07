package access

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func signedRequest(t *testing.T, key []byte, now time.Time) *http.Request {
	t.Helper()
	r := httptest.NewRequest("POST", "http://plugin/api/v1/clusters/r1/scans", strings.NewReader("{}"))
	r.Header.Set("Idempotency-Key", "one")
	digest := sha256.Sum256([]byte("{}"))
	c := Claims{Issuer: "rainbond-console", Actor: "7", Enterprise: "e1", Region: "r1", Permission: "cluster-admin", Method: r.Method, Path: r.URL.RequestURI(), BodyHash: hex.EncodeToString(digest[:]), RequestKey: "one", IssuedAt: now.Unix()}
	raw, _ := json.Marshal(c)
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	m := hmac.New(sha256.New, key)
	m.Write([]byte(encoded))
	r.Header.Set("X-Cleanup-Context", encoded)
	r.Header.Set("X-Cleanup-Signature", hex.EncodeToString(m.Sum(nil)))
	return r
}
func TestSignedScopeAndBody(t *testing.T) {
	key := bytes.Repeat([]byte{1}, 32)
	now := time.Now()
	v := Validator{Key: key, Region: "r1", Now: func() time.Time { return now }}
	r := signedRequest(t, key, now)
	if !v.Authorize(r) || FromContext(r.Context()).Actor != "7" {
		t.Fatal("valid identity rejected")
	}
	cases := []struct {
		name   string
		mutate func(*http.Request)
	}{{"region", func(r *http.Request) { r.URL.Path = "/api/v1/clusters/r2/scans" }}, {"method", func(r *http.Request) { r.Method = "DELETE" }}, {"key", func(r *http.Request) { r.Header.Set("Idempotency-Key", "two") }}, {"forged", func(r *http.Request) { r.Header.Set("X-Cleanup-Signature", strings.Repeat("0", 64)) }}}
	for _, tc := range cases {
		r := signedRequest(t, key, now)
		tc.mutate(r)
		if v.Authorize(r) {
			t.Fatal(tc.name)
		}
	}
	if v.Authorize(signedRequest(t, key, now.Add(-3*time.Minute))) {
		t.Fatal("expired context")
	}
}
