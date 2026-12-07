package objectstore

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestVersionedObjectsAndMultipartAreInventoriedSeparately(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Errorf("inventory attempted %s", r.Method)
			w.WriteHeader(405)
			return
		}
		w.Header().Set("Content-Type", "application/xml")
		switch {
		case r.URL.Query().Has("versioning"):
			fmt.Fprint(w, `<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>`)
		case r.URL.Query().Has("versions"):
			fmt.Fprint(w, `<ListVersionsResult><IsTruncated>false</IsTruncated><Version><Key>tmp/app.zip</Key><VersionId>version1</VersionId><IsLatest>true</IsLatest><Size>100</Size><ETag>etag</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Version><DeleteMarker><Key>tmp/removed.zip</Key><VersionId>marker1</VersionId><LastModified>2026-01-02T00:00:00Z</LastModified></DeleteMarker></ListVersionsResult>`)
		case r.URL.Query().Has("uploads"):
			fmt.Fprint(w, `<ListMultipartUploadsResult><IsTruncated>false</IsTruncated><Upload><Key>tmp/upload.zip</Key><UploadId>upload1</UploadId><Initiated>2026-01-01T00:00:00Z</Initiated></Upload></ListMultipartUploadsResult>`)
		case r.URL.Query().Has("uploadId"):
			fmt.Fprint(w, `<ListPartsResult><IsTruncated>false</IsTruncated><Part><PartNumber>1</PartNumber><Size>50</Size><ETag>part</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Part></ListPartsResult>`)
		default:
			w.WriteHeader(400)
		}
	}))
	defer server.Close()
	dir := t.TempDir()
	a, b := filepath.Join(dir, "access"), filepath.Join(dir, "secret")
	os.WriteFile(a, []byte("fixture-access"), 0600)
	os.WriteFile(b, []byte("fixture-secret"), 0600)
	c, err := New(Config{Endpoint: server.URL, Bucket: "bucket", Prefix: "tmp/", AccessKeyFile: a, SecretKeyFile: b, AllowHTTP: true})
	if err != nil {
		t.Fatal(err)
	}
	rows, err := c.Inventory(context.Background(), "region")
	if err != nil || len(rows) != 3 {
		t.Fatal(len(rows), err)
	}
	for _, row := range rows {
		if !row.Observed || row.Selectable() || row.Protection != "reference_unknown" {
			t.Fatal("unknown business references must remain protected", row)
		}
		if row.Locator == nil || row.Locator.Bucket != "bucket" || row.Locator.StorageID != server.URL {
			t.Fatal("missing object locator")
		}
		if row.ResourceType == "object_version" && (row.Locator.VersionID != "version1" || row.Locator.Key != "tmp/app.zip") {
			t.Fatal("version identity lost")
		}
		if row.ResourceType == "multipart" && (row.Locator.UploadID != "upload1" || row.Locator.Key != "tmp/upload.zip") {
			t.Fatal("upload identity lost")
		}
		if row.ResourceType == "delete_marker" && (row.Locator.VersionID != "marker1" || row.SizeKnown == nil || *row.SizeKnown) {
			t.Fatal("delete marker must be visible with unknown metadata size")
		}
		if row.LastModified == nil || row.UnusedSince != nil {
			t.Fatal("native modification timestamp missing or treated as idle")
		}
	}
	if rows[0].ID == rows[1].ID {
		t.Fatal("object and upload identities collide")
	}
}
func TestRejectsUnscopedBucketScan(t *testing.T) {
	if _, err := New(Config{Endpoint: "https://storage.invalid", Bucket: "bucket"}); err == nil {
		t.Fatal("empty prefix must not scan whole bucket")
	}
}
