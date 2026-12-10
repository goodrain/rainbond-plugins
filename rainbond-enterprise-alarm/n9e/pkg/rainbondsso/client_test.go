package rainbondsso

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func configured() Config {
	return Config{Enabled: true, Protocol: 1, ContextURL: "http://rbd-app-ui.system.svc.cluster.local:7070/console/regions/region/plugins/rainbond-enterprise-alarm/session-context", Enterprise: "enterprise", Region: "region", AppID: "app"}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

const validResponse = `{"bean":{"protocol":1,"user_id":7,"username":"fixture-user","enterprise_id":"enterprise","region_name":"region","plugin_id":"rainbond-enterprise-alarm","region_app_id":"app","access":true,"role":"Admin"}}`

func TestContextAddressMustBeTheInstalledPlatformService(t *testing.T) {
	for _, bad := range []string{
		"http://127.0.0.1:7070/console/regions/region/plugins/rainbond-enterprise-alarm/session-context",
		"http://example.com:7070/console/regions/region/plugins/rainbond-enterprise-alarm/session-context",
		"http://rbd-app-ui.system.svc.cluster.local:8080/console/regions/region/plugins/rainbond-enterprise-alarm/session-context",
		"http://rbd-app-ui.system.svc.cluster.local:7070/other",
		"http://rbd-app-ui.system.svc.cluster.local:7070/console/regions/other/plugins/rainbond-enterprise-alarm/session-context",
		"http://rbd-app-ui.system.svc.cluster.local:7070/console/regions/region/plugins/rainbond-enterprise-alarm/session-context?url=x",
		"http://rbd-app-ui.system.svc.cluster.local:7070/console/regions/region/plugins/rainbond-enterprise-alarm/session-context#x",
	} {
		c := configured()
		c.ContextURL = bad
		if _, err := New(c); err == nil {
			t.Fatalf("untrusted context address accepted")
		}
	}
	if _, err := New(configured()); err != nil {
		t.Fatal(err)
	}
}

func TestEnvironmentBindingIsExplicitAndComplete(t *testing.T) {
	values := map[string]string{"RAINBOND_SSO_ENABLED": "true", "RAINBOND_SSO_PROTOCOL": "1", "RAINBOND_SSO_CONTEXT_URL": configured().ContextURL, "RAINBOND_SSO_ENTERPRISE_ID": "enterprise", "RAINBOND_SSO_REGION_NAME": "region", "RAINBOND_SSO_REGION_APP_ID": "app"}
	lookup := func(k string) (string, bool) { v, ok := values[k]; return v, ok }
	c, err := FromEnvironment(lookup)
	if err != nil || c != configured() {
		t.Fatal("complete binding rejected")
	}
	delete(values, "RAINBOND_SSO_CONTEXT_URL")
	if c, err := FromEnvironment(lookup); err == nil || !c.Enabled {
		t.Fatal("incomplete managed binding fell back to local")
	}
	values["RAINBOND_SSO_ENABLED"] = "invalid"
	if c, err := FromEnvironment(lookup); err == nil || !c.Enabled {
		t.Fatal("invalid managed flag fell back to local")
	}
	delete(values, "RAINBOND_SSO_ENABLED")
	if c, err := FromEnvironment(lookup); err != nil || c.Enabled {
		t.Fatal("ordinary deployment changed")
	}
}

func TestVerifierUsesOnlyTheCurrentCredentialAndInstalledBinding(t *testing.T) {
	calls := 0
	client, err := New(configured())
	if err != nil {
		t.Fatal(err)
	}
	client.http.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		body, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || string(body) != `{"region_app_id":"app"}` || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "GRJWT synthetic-fixture" {
			t.Fatal("unexpected verification request")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(validResponse))}, nil
	})
	for i := 0; i < 2; i++ {
		identity, err := client.Verify(context.Background(), "synthetic-fixture")
		if err != nil || identity.UserID != 7 || identity.Username != "fixture-user" {
			t.Fatal("verified identity unavailable", err)
		}
	}
	if calls != 2 {
		t.Fatal("authentication result was cached")
	}
}

func TestNonMatchingIdentityOrProtocolFailsClosed(t *testing.T) {
	for _, pair := range [][2]string{{`"protocol":1`, `"protocol":true`}, {`"protocol":1`, `"protocol":1.0`}, {`"protocol":1`, `"protocol":"1"`}, {`"user_id":7`, `"user_id":0`}, {`"user_id":7`, `"user_id":7.5`}, {`"enterprise_id":"enterprise"`, `"enterprise_id":"foreign"`}, {`"region_name":"region"`, `"region_name":"foreign"`}, {`"region_app_id":"app"`, `"region_app_id":"foreign"`}, {`"plugin_id":"rainbond-enterprise-alarm"`, `"plugin_id":"other"`}, {`"access":true`, `"access":false`}, {`"role":"Admin"`, `"role":"Standard"`}, {`"username":"fixture-user"`, `"username":""`}} {
		client, _ := New(configured())
		client.http.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(strings.Replace(validResponse, pair[0], pair[1], 1)))}, nil
		})
		if _, err := client.Verify(context.Background(), "synthetic-fixture"); err == nil {
			t.Fatal("foreign or malformed identity accepted")
		}
	}
}

func TestHTTPFailuresAreBoundedAndNeverFallback(t *testing.T) {
	for _, status := range []int{401, 403, 404, 405, 429, 500, 503} {
		client, _ := New(configured())
		calls := 0
		client.http.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			calls++
			return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("private-body-not-for-errors"))}, nil
		})
		_, err := client.Verify(context.Background(), "synthetic-fixture")
		if err == nil || calls != 1 || strings.Contains(err.Error(), "private-body") {
			t.Fatal("failure was retried, accepted, or disclosed")
		}
		want := 503
		if status == 401 || status == 403 {
			want = status
		}
		if status == 404 || status == 405 {
			want = 404
		}
		if Status(err) != want {
			t.Fatal("unexpected failure status")
		}
	}
	for _, body := range []string{"not-json", "{}", validResponse + "{}", strings.Repeat("x", 17000)} {
		client, _ := New(configured())
		client.http.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
		})
		if _, err := client.Verify(context.Background(), "synthetic-fixture"); err == nil {
			t.Fatal("unbounded or invalid response accepted")
		}
	}
}

func TestTransportDoesNotUseEnvironmentProxyOrRedirect(t *testing.T) {
	client, _ := New(configured())
	transport := client.http.Transport.(*http.Transport)
	if transport.Proxy != nil || client.http.Timeout <= 0 || client.http.Timeout.Seconds() > 5 {
		t.Fatal("unsafe transport defaults")
	}
	if client.http.CheckRedirect(&http.Request{}, nil) == nil {
		t.Fatal("redirect accepted")
	}
	if _, err := client.Verify(context.Background(), ""); Status(err) != 401 {
		t.Fatal("missing credential accepted")
	}
	if _, err := client.Verify(context.Background(), "fixture\r\nheader"); Status(err) != 401 {
		t.Fatal("header injection accepted")
	}
}

func TestMappedUsernameCannotOverwriteBarePlatformUserID(t *testing.T) {
	a := SubjectUsername("enterprise", 1)
	if a == "1" || a == "root" || a == "" || len(a) > 64 || a != SubjectUsername("enterprise", 1) || a == SubjectUsername("other", 1) || a == SubjectUsername("enterprise", 2) {
		t.Fatal("subject mapping is unstable or unscoped")
	}
}
