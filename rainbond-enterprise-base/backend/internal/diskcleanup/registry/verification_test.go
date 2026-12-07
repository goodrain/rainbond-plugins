package registry

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

func TestManifestVerificationNeverDeletesAndRequiresExactEvidence(t *testing.T) {
	body := `{"schemaVersion":2,"layers":[]}`
	d := digest(body)
	for _, tc := range []struct {
		name       string
		status     int
		body, want string
	}{
		{"present", 200, body, "present"},
		{"absent", 404, `{"errors":[{"code":"MANIFEST_UNKNOWN"}]}`, "absent"},
		{"proxy404", 404, `not found`, "unknown"},
		{"repository404", 404, `{"errors":[{"code":"NAME_UNKNOWN"}]}`, "unknown"},
		{"denied", 403, `denied`, "unknown"},
		{"wrongcontent", 200, `{"schemaVersion":1}`, "unknown"},
		{"unavailable", 503, `unavailable`, "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requests := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.Method != http.MethodGet || r.URL.Path != "/v2/app/manifests/"+d {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			c, _ := New(Config{URL: server.URL, AllowHTTP: true})
			l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: d}
			id, _ := l.ResourceID("r")
			artifact, _ := l.ArtifactID()
			row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}
			got := c.VerifyManifest(context.Background(), row)
			if got.State != tc.want || requests != 1 {
				t.Fatal(got, requests)
			}
			row.Locator.StorageID = "http://other.invalid"
			if got = c.VerifyManifest(context.Background(), row); got.State != "unknown" || requests != 1 {
				t.Fatal("forged locator followed", got, requests)
			}
		})
	}
}
