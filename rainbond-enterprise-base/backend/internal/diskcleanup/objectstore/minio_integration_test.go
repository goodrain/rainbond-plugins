package objectstore

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go/aws"
	"github.com/aws/aws-sdk-go/service/s3"
	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

// Explicit opt-in. This starts its own loopback server and temporary data root;
// it cannot connect to an existing MinIO endpoint or a production bucket.
func TestMinIOSelectedVersionAndUploadDeletion(t *testing.T) {
	binary := os.Getenv("CLEANUP_TEST_MINIO_BINARY")
	if binary == "" {
		t.Skip("set CLEANUP_TEST_MINIO_BINARY to a trusted local MinIO binary")
	}
	binary, err := filepath.Abs(binary)
	if err != nil {
		t.Fatal("invalid binary path")
	}
	root := t.TempDir()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	listener.Close()
	// Ephemeral test-only credentials stay inside this process and temporary files.
	random := func() string {
		data := make([]byte, 24)
		if _, err := rand.Read(data); err != nil {
			t.Fatal("test random generation failed")
		}
		return hex.EncodeToString(data)
	}
	user, password := random(), random()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "server", filepath.Join(root, "data"), "--address", address, "--console-address", "127.0.0.1:0", "--quiet")
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + root, "TMPDIR=" + root, "MINIO_ROOT_USER=" + user, "MINIO_ROOT_PASSWORD=" + password, "MINIO_BROWSER=off", "MINIO_UPDATE=off"}
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	if err = cmd.Start(); err != nil {
		t.Fatal("could not start isolated MinIO")
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-exited:
		case <-time.After(5 * time.Second):
			t.Error("isolated MinIO did not exit")
		}
	})
	endpoint := "http://" + address
	httpClient := &http.Client{Timeout: time.Second}
	ready := false
	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); {
		response, err := httpClient.Get(endpoint + "/minio/health/ready")
		if err == nil {
			response.Body.Close()
			if response.StatusCode == 200 {
				ready = true
				break
			}
		}
		select {
		case err := <-exited:
			exited <- err
			t.Fatal("isolated MinIO exited before readiness")
		default:
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !ready {
		t.Fatal("isolated MinIO readiness timed out")
	}
	accessPath, secretPath := filepath.Join(root, "access"), filepath.Join(root, "secret")
	for path, value := range map[string]string{accessPath: user, secretPath: password} {
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal("could not write temporary credentials")
		}
	}
	c, err := New(Config{Endpoint: endpoint, Bucket: "cleanup-isolated", Prefix: "tmp/", AccessKeyFile: accessPath, SecretKeyFile: secretPath, AllowHTTP: true})
	if err != nil {
		t.Fatal("could not create isolated client")
	}
	bucket := aws.String("cleanup-isolated")
	if _, err = c.client.CreateBucketWithContext(ctx, &s3.CreateBucketInput{Bucket: bucket}); err != nil {
		t.Fatal("create test bucket failed")
	}
	if _, err = c.client.PutBucketVersioningWithContext(ctx, &s3.PutBucketVersioningInput{Bucket: bucket, VersioningConfiguration: &s3.VersioningConfiguration{Status: aws.String("Enabled")}}); err != nil {
		t.Fatal("enable test versioning failed")
	}
	put := func(key, body string) string {
		out, err := c.client.PutObjectWithContext(ctx, &s3.PutObjectInput{Bucket: bucket, Key: aws.String(key), Body: bytes.NewReader([]byte(body))})
		if err != nil || aws.StringValue(out.VersionId) == "" {
			t.Fatal("create isolated object version failed")
		}
		return *out.VersionId
	}
	original := put("tmp/app.zip", "original selected version")
	retained := put("tmp/retained.zip", "retained object")
	createUpload := func(key string) string {
		out, err := c.client.CreateMultipartUploadWithContext(ctx, &s3.CreateMultipartUploadInput{Bucket: bucket, Key: aws.String(key)})
		if err != nil || aws.StringValue(out.UploadId) == "" {
			t.Fatal("create isolated upload failed")
		}
		if _, err = c.client.UploadPartWithContext(ctx, &s3.UploadPartInput{Bucket: bucket, Key: aws.String(key), UploadId: out.UploadId, PartNumber: aws.Int64(1), Body: bytes.NewReader([]byte("isolated part"))}); err != nil {
			t.Fatal("write isolated part failed")
		}
		return *out.UploadId
	}
	upload := createUpload("tmp/upload.zip")
	otherUpload := createUpload("tmp/other.zip")
	rows, err := c.Inventory(ctx, "isolated")
	if !errors.Is(err, ErrMultipartInventory) {
		t.Fatal("MinIO prefix listing must report incomplete multipart coverage")
	}
	var versionTarget, uploadTarget cleanup.Resource
	for _, row := range rows {
		if row.Locator.VersionID == original {
			versionTarget = row
		}
		if row.Locator.UploadID == upload {
			uploadTarget = row
		}
	}
	if versionTarget.ID == "" {
		t.Fatal("version inventory lost an existing object")
	}
	if uploadTarget.ID != "" {
		t.Fatal("unexpected prefix-list capability; reassess MinIO coverage detection")
	}
	// The test owns its upload-session ledger, returned by CreateMultipartUpload.
	// Production needs an equivalent authoritative ledger, not guessed keys.
	loc := cleanup.ResourceLocator{Kind: "multipart", StorageID: endpoint, Bucket: *bucket, Key: "tmp/upload.zip", UploadID: upload}
	id, _ := loc.ResourceID("isolated")
	artifact, _ := loc.ArtifactID()
	parts, partErr := c.client.ListPartsWithContext(ctx, &s3.ListPartsInput{Bucket: bucket, Key: aws.String(loc.Key), UploadId: aws.String(upload)})
	if partErr != nil || len(parts.Parts) != 1 || parts.Parts[0].Size == nil {
		t.Fatal("owned upload-session parts not readable")
	}
	known := true
	uploadTarget = cleanup.Resource{ID: id, ArtifactID: artifact, Cluster: "isolated", Category: "uploads", ResourceType: "multipart", Locator: &loc, SizeKnown: &known, SizeBytes: uint64(*parts.Parts[0].Size)}
	if versionTarget.SizeKnown == nil || !*versionTarget.SizeKnown || versionTarget.SizeBytes != uint64(len("original selected version")) {
		t.Fatal("version size not collected correctly")
	}
	if uploadTarget.SizeKnown == nil || !*uploadTarget.SizeKnown || uploadTarget.SizeBytes != uint64(len("isolated part")) {
		t.Fatal("multipart size not collected correctly")
	}
	// A same-key new version arrives after scan; it must survive old-version deletion.
	replacement := put("tmp/app.zip", "new version must survive")
	for _, target := range []*cleanup.Resource{&versionTarget, &uploadTarget} {
		// Test-only reference authority: these objects are owned solely by this test.
		target.Protection = ""
		target.Decision = "direct"
		receipt, err := c.DeleteObject(ctx, *target, testObjectFence{})
		if err != nil || receipt.State != "deleted" {
			t.Fatalf("exact target deletion unconfirmed: state=%s", receipt.State)
		}
		if observation := c.VerifyResource(ctx, *target); observation.State != "absent" {
			t.Fatal("deleted target remains present")
		}
	}
	after, err := c.Inventory(ctx, "isolated")
	if !errors.Is(err, ErrMultipartInventory) {
		t.Fatal("post-delete inventory must retain incomplete coverage")
	}
	versions, uploads := map[string]bool{}, map[string]bool{}
	for _, row := range after {
		versions[row.Locator.VersionID] = true
		uploads[row.Locator.UploadID] = true
	}
	retainedParts, partErr := c.client.ListPartsWithContext(ctx, &s3.ListPartsInput{Bucket: bucket, Key: aws.String("tmp/other.zip"), UploadId: aws.String(otherUpload)})
	if partErr != nil || len(retainedParts.Parts) != 1 {
		t.Fatal("unselected upload parts were removed")
	}
	if versions[original] || uploads[upload] || !versions[replacement] || !versions[retained] {
		t.Fatal("selected deletion affected retained resources or failed to remove targets")
	}
	current, err := c.client.GetObjectWithContext(ctx, &s3.GetObjectInput{Bucket: bucket, Key: aws.String("tmp/app.zip")})
	if err != nil {
		t.Fatal("new version no longer readable")
	}
	data, err := io.ReadAll(current.Body)
	current.Body.Close()
	if err != nil || string(data) != "new version must survive" {
		t.Fatal("same-key replacement content changed")
	}
	t.Log("real MinIO: selected original version and upload removed; same-key new version, unselected object and upload preserved")
}
