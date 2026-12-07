package access

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestConsoleSessionRejectsUntrustedIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
		allowed    bool
	}{
		{"admin", `{"code":200,"data":{"bean":{"user_id":1,"enterprise_id":"e","is_enterprise_admin":true}}}`, 200, true},
		{"member", `{"code":200,"data":{"bean":{"user_id":1,"enterprise_id":"e","is_enterprise_admin":false}}}`, 200, false},
		{"other enterprise", `{"code":200,"data":{"bean":{"user_id":1,"enterprise_id":"other","is_enterprise_admin":true}}}`, 200, false},
		{"expired", `{}`, 401, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/console/users/details" || r.Header.Get("Authorization") != "GRJWT test-session" {
					t.Error("incorrect session validation")
				}
				w.WriteHeader(tc.status)
				w.Write([]byte(tc.body))
			}))
			defer server.Close()
			c := ConsoleSession{URL: server.URL, Enterprise: "e", Region: "r"}
			for _, origin := range []string{"http://plugin.test", "http://attacker.test", ""} {
				r := httptest.NewRequest("POST", "http://plugin.test/api/v1/clusters/r/scans", nil)
				r.AddCookie(&http.Cookie{Name: "token", Value: "test-session"})
				r.Header.Set("Origin", origin)
				if got := c.Authorize(r); got != (tc.allowed && origin == "http://plugin.test") {
					t.Fatal("authorization or CSRF mismatch", origin, got)
				}
			}
			r := httptest.NewRequest("GET", "http://plugin.test/api/v1/clusters", nil)
			if c.Authorize(r) {
				t.Fatal("anonymous access")
			}
			r.AddCookie(&http.Cookie{Name: "token", Value: "test-session"})
			r.URL.Path = "/api/v1/clusters/other/overview"
			if c.Authorize(r) {
				t.Fatal("region escape")
			}
		})
	}
}

func TestConsoleSessionAllowsConfiguredOriginThroughProxy(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"user_id":1,"enterprise_id":"e","is_enterprise_admin":true}}}`))
	}))
	defer server.Close()
	for _, tc := range []struct {
		origin, configured string
		cookie, allow      bool
	}{
		{"https://console.example", "https://console.example", true, true},
		{"https://console.example", "https://console.example", false, false},
		{"https://evil.example", "https://console.example", true, false},
		{"https://console.example.evil", "https://console.example", true, false},
		{"http://console.example", "https://console.example", true, false},
		{"https://console.example:444", "https://console.example", true, false},
		{"https://console.example/path", "https://console.example", true, false},
		{"", "https://console.example", true, false},
		{"https://console.example", "https://console.example/path", true, false},
		{"https://console.example", "", true, false},
	} {
		c := ConsoleSession{URL: server.URL, Enterprise: "e", Region: "r", PublicOrigin: tc.configured}
		r := httptest.NewRequest("POST", "http://backend.svc:8080/api/v1/clusters/r/scans", nil)
		r.Header.Set("Origin", tc.origin)
		r.Header.Set("X-Forwarded-Host", "console.example")
		if tc.cookie {
			r.AddCookie(&http.Cookie{Name: "token", Value: "test-session"})
		}
		if got := c.Authorize(r); got != tc.allow {
			t.Errorf("origin=%q configured=%q cookie=%v allowed=%v", tc.origin, tc.configured, tc.cookie, got)
		}
	}
}
