package registry

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type testDeletionFence struct {
	entered bool
	permit  string
	err     error
}

func (f *testDeletionFence) WithManifestDeletion(ctx context.Context, resource cleanup.Resource, action func(context.Context) error) error {
	if f.err != nil {
		return f.err
	}
	f.entered = true
	defer func() { f.entered = false }()
	if f.permit != "" {
		var err error
		ctx, err = WithManifestDeletionPermit(ctx, resource, f.permit)
		if err != nil {
			return err
		}
	}
	return action(ctx)
}

func TestManifestDeletionRequiresFenceAndVerifiesAbsence(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	d := digest(raw)
	for _, tc := range []struct {
		name        string
		fence       bool
		rejected    bool
		response    int
		stillExists bool
		want        string
		deletes     int
	}{
		{"no fence", false, false, 202, false, "failed", 0},
		{"new reference", true, true, 202, false, "failed", 0},
		{"confirmed", true, false, 202, false, "pending_gc", 1},
		{"denied", true, false, 403, false, "failed", 1},
		{"not supported", true, false, 405, false, "failed", 1},
		{"server error", true, false, 500, false, "unknown", 1},
		{"accepted but remains", true, false, 202, true, "unknown", 1},
		{"unexpected success", true, false, 200, false, "unknown", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := &testDeletionFence{permit: "owned-test-permit"}
			if tc.rejected {
				f.err = cleanup.ErrConflict
			}
			deletes := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/v2/app/manifests/"+d {
					t.Errorf("unexpected target %s", r.URL.Path)
					w.WriteHeader(500)
					return
				}
				if !f.entered {
					t.Error("request outside deletion fence")
				}
				if r.Method == http.MethodDelete {
					if r.Header.Get("X-Rainbond-Cleanup-Permit") != f.permit {
						t.Error("selected delete lacks coordinator permit")
					}
					deletes++
					w.WriteHeader(tc.response)
					return
				}
				if r.Header.Get("X-Rainbond-Cleanup-Permit") != "" {
					t.Error("permit leaked to read request")
				}
				if r.Method != http.MethodGet {
					t.Errorf("unexpected method %s", r.Method)
				}
				if deletes > 0 && !tc.stillExists {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(404)
					fmt.Fprint(w, `{"errors":[{"code":"MANIFEST_UNKNOWN"}]}`)
					return
				}
				w.Header().Set("Docker-Content-Digest", d)
				fmt.Fprint(w, raw)
			}))
			defer server.Close()
			c, _ := New(Config{URL: server.URL, AllowHTTP: true})
			l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: d}
			id, _ := l.ResourceID("r")
			artifact, _ := l.ArtifactID()
			row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l, Observed: true}
			var gate ManifestDeletionFence
			if tc.fence {
				gate = f
			}
			receipt, err := c.DeleteManifest(context.Background(), row, gate)
			if receipt.State != tc.want || deletes != tc.deletes {
				t.Fatalf("receipt=%+v requests=%d error=%v", receipt, deletes, err)
			}
			if tc.want == "pending_gc" && err != nil {
				t.Fatal(err)
			}
			if tc.want != "pending_gc" && err == nil {
				t.Fatal("missing error")
			}
		})
	}
}

func TestManifestDeletionInvalidTargetsNeverReachRegistry(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests++; w.WriteHeader(500) }))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	for _, repo := range []string{"../app", "app%2fother", "app//other", "app:tag", "app/", "App"} {
		l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: repo, Digest: "sha256:" + strings.Repeat("a", 64)}
		id, _ := l.ResourceID("r")
		artifact, _ := l.ArtifactID()
		row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}
		receipt, err := c.DeleteManifest(context.Background(), row, &testDeletionFence{})
		if err == nil || receipt.State != "failed" {
			t.Fatalf("%s: %v %+v", repo, err, receipt)
		}
	}
	l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := l.ResourceID("r")
	artifact, _ := l.ArtifactID()
	valid := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}
	for _, mutate := range []func(*cleanup.Resource){
		func(r *cleanup.Resource) { r.ID = "other" }, func(r *cleanup.Resource) { r.ArtifactID = "other" },
		func(r *cleanup.Resource) { r.Cluster = "other" }, func(r *cleanup.Resource) { r.Category = "templates" },
		func(r *cleanup.Resource) { r.Locator = nil },
		func(r *cleanup.Resource) {
			loc := *r.Locator
			loc.StorageID = "https://other.invalid"
			r.Locator = &loc
			r.ID, _ = loc.ResourceID("r")
			r.ArtifactID, _ = loc.ArtifactID()
		},
	} {
		row := valid
		mutate(&row)
		receipt, err := c.DeleteManifest(context.Background(), row, &testDeletionFence{})
		if err == nil || receipt.State != "failed" {
			t.Fatal(receipt, err)
		}
	}
	if requests != 0 {
		t.Fatal("invalid target reached network", requests)
	}
}

type fenceFunc func(context.Context, cleanup.Resource, func(context.Context) error) error

func (f fenceFunc) WithManifestDeletion(ctx context.Context, r cleanup.Resource, action func(context.Context) error) error {
	return f(ctx, r, action)
}

func TestManifestDeletionDoesNotTrustGeneric404OrReplayUncertainWrites(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	d := digest(raw)
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"proxy404", "not found", 404}, {"wrong error", `{"errors":[{"code":"NAME_UNKNOWN"}]}`, 404},
		{"verification denied", `{"errors":[{"code":"UNAUTHORIZED"}]}`, 401},
		{"verification too large", strings.Repeat("x", 65537), 404},
	} {
		t.Run(tc.name, func(t *testing.T) {
			deletes := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "DELETE" {
					deletes++
					w.WriteHeader(202)
					return
				}
				if deletes == 0 {
					fmt.Fprint(w, raw)
					return
				}
				w.WriteHeader(tc.status)
				fmt.Fprint(w, tc.body)
			}))
			defer server.Close()
			c, _ := New(Config{URL: server.URL, AllowHTTP: true})
			l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: d}
			id, _ := l.ResourceID("r")
			artifact, _ := l.ArtifactID()
			receipt, err := c.DeleteManifest(context.Background(), cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}, &testDeletionFence{})
			if err == nil || receipt.State != "unknown" || deletes != 1 {
				t.Fatal(receipt, err, deletes)
			}
		})
	}
}

func TestManifestDeletionCancellationAndMissingFenceCallback(t *testing.T) {
	c, _ := New(Config{URL: "http://127.0.0.1:1", AllowHTTP: true})
	l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://127.0.0.1:1", Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := l.ResourceID("r")
	artifact, _ := l.ArtifactID()
	row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	receipt, err := c.DeleteManifest(ctx, row, &testDeletionFence{})
	if err == nil || receipt.State != "failed" {
		t.Fatal(receipt, err)
	}
	receipt, err = c.DeleteManifest(context.Background(), row, fenceFunc(func(context.Context, cleanup.Resource, func(context.Context) error) error { return nil }))
	if err == nil || receipt.State != "failed" {
		t.Fatal(receipt, err)
	}
}

func TestManifestDeletionDoesNotFollowRedirects(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	d := digest(raw)
	forwarded := 0
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { forwarded++; w.WriteHeader(202) }))
	defer other.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "DELETE" {
			w.Header().Set("Location", other.URL)
			w.WriteHeader(307)
			return
		}
		fmt.Fprint(w, raw)
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: d}
	id, _ := l.ResourceID("r")
	artifact, _ := l.ArtifactID()
	receipt, err := c.DeleteManifest(context.Background(), cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}, &testDeletionFence{})
	if err == nil || receipt.State != "unknown" || forwarded != 0 {
		t.Fatal(receipt, err, forwarded)
	}
}

func TestManifestDeletionDigestRecheckRejectsChangedContent(t *testing.T) {
	deletes := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "DELETE" {
			deletes++
		}
		fmt.Fprint(w, `{"schemaVersion":2}`)
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	l := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := l.ResourceID("r")
	artifact, _ := l.ArtifactID()
	receipt, err := c.DeleteManifest(context.Background(), cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &l}, &testDeletionFence{})
	if err == nil || receipt.State != "failed" || deletes != 0 {
		t.Fatal(receipt, err, deletes)
	}
}

func TestDeletionFenceCannotRunActionAfterReturning(t *testing.T) {
	raw := `{"schemaVersion":2,"config":{"digest":"sha256:` + strings.Repeat("a", 64) + `","size":10},"layers":[]}`
	d := digest(raw)
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests++; fmt.Fprint(w, raw) }))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: d}
	id, _ := locator.ResourceID("r")
	artifact, _ := locator.ArtifactID()
	resource := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &locator}
	var delayed func(context.Context) error
	fence := fenceFunc(func(ctx context.Context, row cleanup.Resource, action func(context.Context) error) error {
		delayed = action
		return nil
	})
	receipt, err := c.DeleteManifest(context.Background(), resource, fence)
	if err == nil || receipt.State != "failed" {
		t.Fatal("fence without a completed action was accepted", receipt, err)
	}
	if delayed == nil {
		t.Fatal("missing callback")
	}
	if err := delayed(context.Background()); err == nil {
		t.Fatal("late callback was accepted")
	}
	if requests != 0 {
		t.Fatal("expired deletion callback reached registry", requests)
	}
}

func TestDeletionFenceReturningDuringActionCancelsAndJoins(t *testing.T) {
	started := make(chan struct{})
	exited := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("delete sent after protection was released")
		}
		close(started)
		<-r.Context().Done()
	}))
	defer server.Close()
	c, _ := New(Config{URL: server.URL, AllowHTTP: true})
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: server.URL, Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := locator.ResourceID("r")
	artifact, _ := locator.ArtifactID()
	resource := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "registry_unreferenced", Locator: &locator}
	fence := fenceFunc(func(ctx context.Context, row cleanup.Resource, action func(context.Context) error) error {
		go func() { defer close(exited); _ = action(ctx) }()
		<-started
		return nil
	})
	receipt, err := c.DeleteManifest(context.Background(), resource, fence)
	if err == nil || receipt.State != "unknown" {
		t.Fatal("premature protection release reported success", receipt, err)
	}
	<-exited
}

func TestDeletionPermitRejectsInvalidResourceAndHeader(t *testing.T) {
	locator := cleanup.ResourceLocator{Kind: "registry_manifest", StorageID: "http://owned.invalid", Repository: "app", Digest: "sha256:" + strings.Repeat("a", 64)}
	id, _ := locator.ResourceID("owned")
	artifact, _ := locator.ArtifactID()
	row := cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "owned", Locator: &locator}
	for _, value := range []string{"", "line\r\nbreak", strings.Repeat("x", 8193)} {
		if _, err := WithManifestDeletionPermit(context.Background(), row, value); err == nil {
			t.Fatal("invalid permit accepted")
		}
	}
	row.ID = "different-resource"
	if _, err := WithManifestDeletionPermit(context.Background(), row, "owned-test-permit"); err == nil {
		t.Fatal("mismatched resource accepted")
	}
}
