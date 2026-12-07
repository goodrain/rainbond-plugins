package objectstore

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

type testObjectFence struct{}

func (testObjectFence) WithObjectDeletion(ctx context.Context, _ cleanup.Resource, action func(context.Context) error) error {
	return action(ctx)
}

func testCollector(t *testing.T, handler http.HandlerFunc) (*Collector, *httptest.Server) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	root := t.TempDir()
	a, b := filepath.Join(root, "access"), filepath.Join(root, "secret")
	for path, value := range map[string]string{a: "fixture-access", b: "fixture-secret"} {
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	c, err := New(Config{Endpoint: server.URL, Bucket: "bucket", Prefix: "tmp/", AccessKeyFile: a, SecretKeyFile: b, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	return c, server
}
func selectedObject(endpoint, kind string) cleanup.Resource {
	l := cleanup.ResourceLocator{Kind: kind, StorageID: endpoint, Bucket: "bucket", Key: "tmp/selected.zip"}
	if kind == "object_version" {
		l.VersionID = "original-version"
	} else {
		l.UploadID = "original-upload"
	}
	id, _ := l.ResourceID("r")
	artifact, _ := l.ArtifactID()
	return cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "r", Category: "uploads", ResourceType: kind, Locator: &l, Decision: "direct"}
}
func TestDeleteOnlyOriginalObjectIdentity(t *testing.T) {
	for _, kind := range []string{"object_version", "multipart"} {
		t.Run(kind, func(t *testing.T) {
			deletes := 0
			c, server := testCollector(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/bucket/tmp/selected.zip" {
					t.Errorf("wrong target %s", r.URL.Path)
				}
				if kind == "object_version" && r.URL.Query().Get("versionId") != "original-version" {
					t.Error("version omitted")
				}
				if kind == "multipart" && r.URL.Query().Get("uploadId") != "original-upload" {
					t.Error("upload omitted")
				}
				if r.Method == "DELETE" {
					deletes++
					w.WriteHeader(204)
					return
				}
				if deletes > 0 {
					w.Header().Set("Content-Type", "application/xml")
					w.WriteHeader(404)
					code := "NoSuchVersion"
					if kind == "multipart" {
						code = "NoSuchUpload"
					}
					fmt.Fprintf(w, "<Error><Code>%s</Code></Error>", code)
					return
				}
				if kind == "object_version" {
					w.Header().Set("x-amz-version-id", "original-version")
					w.Header().Set("Content-Length", "0")
					return
				}
				fmt.Fprint(w, "<ListPartsResult><Bucket>bucket</Bucket><Key>tmp/selected.zip</Key><UploadId>original-upload</UploadId><IsTruncated>false</IsTruncated></ListPartsResult>")
			})
			row := selectedObject(server.URL, kind)
			receipt, err := c.DeleteObject(context.Background(), row, testObjectFence{})
			if err != nil || receipt.State != "deleted" || deletes != 1 {
				t.Fatal(receipt, err, deletes)
			}
		})
	}
}
func TestObjectDeletionNeverRetriesAmbiguousWrite(t *testing.T) {
	for _, status := range []int{403, 500} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			deletes := 0
			c, server := testCollector(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "DELETE" {
					deletes++
					w.WriteHeader(status)
					fmt.Fprint(w, "<Error><Code>InternalError</Code></Error>")
					return
				}
				w.Header().Set("x-amz-version-id", "original-version")
				w.Header().Set("Content-Length", "0")
			})
			receipt, err := c.DeleteObject(context.Background(), selectedObject(server.URL, "object_version"), testObjectFence{})
			want := "unknown"
			if status == 403 {
				want = "failed"
			}
			if err == nil || receipt.State != want || deletes != 1 {
				t.Fatal(receipt, err, deletes)
			}
		})
	}
}
func TestRejectUnsafeObjectDeletionBeforeNetwork(t *testing.T) {
	c, server := testCollector(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected %s request", r.Method)
		w.WriteHeader(500)
	})
	for _, scenario := range []string{"no-fence", "null-version", "marker", "outside-prefix", "forged-id", "protected", "dot-segment"} {
		row := selectedObject(server.URL, "object_version")
		var fence ObjectDeletionFence = testObjectFence{}
		switch scenario {
		case "no-fence":
			fence = nil
		case "null-version":
			row.Locator.VersionID = "null"
			row.ID, _ = row.Locator.ResourceID("r")
			row.ArtifactID, _ = row.Locator.ArtifactID()
		case "marker":
			row.ResourceType = "delete_marker"
		case "outside-prefix":
			row.Locator.Key = "other/selected.zip"
			row.ID, _ = row.Locator.ResourceID("r")
			row.ArtifactID, _ = row.Locator.ArtifactID()
		case "dot-segment":
			row.Locator.Key = "tmp/../outside.zip"
			row.ID, _ = row.Locator.ResourceID("r")
			row.ArtifactID, _ = row.Locator.ArtifactID()
		case "forged-id":
			row.ID = "forged"
		case "protected":
			row.Protection = "reference_unknown"
		}
		receipt, err := c.DeleteObject(context.Background(), row, fence)
		if err == nil || receipt.State != "failed" {
			t.Fatal(scenario, receipt, err)
		}
	}
}

type functionFence func(context.Context, cleanup.Resource, func(context.Context) error) error

func (f functionFence) WithObjectDeletion(ctx context.Context, r cleanup.Resource, action func(context.Context) error) error {
	return f(ctx, r, action)
}
func TestObjectFenceCannotReplayOrInvokeAfterReturn(t *testing.T) {
	for _, late := range []bool{false, true} {
		t.Run(fmt.Sprint(late), func(t *testing.T) {
			deletes := 0
			c, server := testCollector(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "DELETE" {
					deletes++
					w.WriteHeader(204)
					return
				}
				if deletes > 0 {
					w.WriteHeader(404)
					fmt.Fprint(w, "<Error><Code>NoSuchVersion</Code></Error>")
					return
				}
				w.Header().Set("x-amz-version-id", "original-version")
				w.Header().Set("Content-Length", "0")
			})
			var callback func(context.Context) error
			fence := functionFence(func(ctx context.Context, _ cleanup.Resource, action func(context.Context) error) error {
				callback = action
				if late {
					return nil
				}
				if err := action(ctx); err != nil {
					return err
				}
				return action(ctx)
			})
			receipt, err := c.DeleteObject(context.Background(), selectedObject(server.URL, "object_version"), fence)
			if err == nil || receipt.State == "deleted" {
				t.Fatal("invalid fence reported success", receipt, err)
			}
			expected := 1
			if late {
				expected = 0
			}
			if deletes != expected {
				t.Fatal("replayed write", deletes)
			}
			if err := callback(context.Background()); err == nil || deletes != expected {
				t.Fatal("late callback ran", err, deletes)
			}
		})
	}
}
func TestObjectVerificationDoesNotTrustGeneric404(t *testing.T) {
	for _, body := range []string{"not found", "<Error><Code>NoSuchBucket</Code></Error>", "<Error><Code>NoSuchKey</Code></Error>"} {
		c, server := testCollector(t, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != "GET" && r.Method != "HEAD" {
				t.Errorf("unexpected mutation: %s", r.Method)
			}
			w.WriteHeader(404)
			fmt.Fprint(w, body)
		})
		if report := c.VerifyResource(context.Background(), selectedObject(server.URL, "object_version")); report.State != "unknown" {
			t.Fatal("generic 404 confirmed absence", report)
		}
	}
}

func TestObjectDeletionRejectsChangedVersionResponse(t *testing.T) {
	c, server := testCollector(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "HEAD" {
			t.Errorf("unexpected request %s", r.Method)
		}
		if r.Header.Get("Cache-Control") != "no-cache" {
			t.Error("verification may use cached result")
		}
		w.Header().Set("x-amz-version-id", "new-version")
		w.Header().Set("Content-Length", "0")
	})
	receipt, err := c.DeleteObject(context.Background(), selectedObject(server.URL, "object_version"), testObjectFence{})
	if err == nil || receipt.State != "failed" {
		t.Fatal("deleted without exact version evidence", receipt, err)
	}
}
