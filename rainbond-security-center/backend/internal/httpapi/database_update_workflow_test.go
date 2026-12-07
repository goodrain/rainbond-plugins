package httpapi

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
)

type localDatabaseActivator struct{}

func (localDatabaseActivator) Activate(context.Context, *database.Bundle) error { return nil }
func makeWorkflowPackage(t *testing.T, source ...string) []byte {
	t.Helper()
	content := map[string]database.ArtifactContent{}
	for _, kind := range []string{"db", "java-db", "checks"} {
		var b bytes.Buffer
		gz := gzip.NewWriter(&b)
		tw := tar.NewWriter(gz)
		files := map[string][]byte{}
		if kind == "checks" {
			files["policies/kubernetes/check.rego"] = []byte("package builtin.kubernetes.test\ndeny { false }")
		} else {
			version, name := 2, "trivy.db"
			if kind == "java-db" {
				version, name = 1, "trivy-java.db"
			}
			files[name] = []byte("local test fixture")
			files["metadata.json"], _ = json.Marshal(database.Metadata{Version: version, UpdatedAt: time.Date(2026, 12, 7, 1, 0, 0, 0, time.UTC), NextUpdate: time.Date(2026, 12, 7, 7, 0, 0, 0, time.UTC)})
		}
		for name, data := range files {
			tw.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: int64(len(data))})
			tw.Write(data)
		}
		tw.Close()
		gz.Close()
		content[kind] = database.ArtifactContent{Layer: b.Bytes()}
		if len(source) > 0 {
			value := content[kind]
			value.Source = source[0]
			content[kind] = value
		}
	}
	var b bytes.Buffer
	if e := database.WritePackage(context.Background(), &b, content); e != nil {
		t.Fatal(e)
	}
	return b.Bytes()
}
func TestDatabaseUpdateHTTPWorkflow(t *testing.T) {
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"fixture-enterprise"}}}`))
	}))
	defer console.Close()
	m, e := database.NewManager(t.TempDir(), localDatabaseActivator{})
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	handler := NewDatabaseUpdateHandler(m, console.URL, "fixture-enterprise")
	mux := http.NewServeMux()
	prefix := "/console/regions/rainbond/backend/plugins/rainbond-security-center"
	mux.Handle(prefix+"/", http.StripPrefix(prefix, handler))
	mux.Handle("/v2/", m.RegistryHandler())
	done := make(chan struct{}, 1)
	mux.HandleFunc("/test/done", func(w http.ResponseWriter, r *http.Request) {
		select {
		case done <- struct{}{}:
		default:
		}
		w.WriteHeader(200)
	})
	browserDir := os.Getenv("SECURITY_DATABASE_BROWSER_DIR")
	if browserDir != "" {
		mux.Handle("/", http.FileServer(http.Dir(browserDir)))
	}
	server := httptest.NewServer(mux)
	defer server.Close()
	data := makeWorkflowPackage(t)
	call := func(method, path string, body io.Reader) *http.Response {
		req, e := http.NewRequest(method, server.URL+prefix+"/api/v1/database-updates"+path, body)
		if e != nil {
			t.Fatal(e)
		}
		req.Header.Set("Authorization", "GRJWT local-fixture")
		res, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		return res
	}
	res := call("POST", "/uploads", nil)
	if res.StatusCode != 200 {
		t.Fatal(res.StatusCode)
	}
	var envelope struct {
		Data database.State `json:"data"`
	}
	json.NewDecoder(res.Body).Decode(&envelope)
	res.Body.Close()
	id := envelope.Data.UploadID
	res = call("PUT", "/uploads/"+id+"?offset=0", bytes.NewReader(data))
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatal("upload", res.StatusCode)
	}
	res = call("POST", "/uploads/"+id+"/complete", nil)
	res.Body.Close()
	for deadline := time.Now().Add(3 * time.Second); m.State().Phase == "validating" && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
	}
	if m.State().Phase != "ready" || m.State().Active != nil {
		t.Fatal("upload activated prematurely", m.State())
	}
	res = call("GET", "/package", nil)
	got, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if !bytes.Equal(got, data) {
		t.Fatal("download not identical")
	}
	res = call("POST", "/apply", nil)
	res.Body.Close()
	for deadline := time.Now().Add(3 * time.Second); m.State().Phase == "applying" && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
	}
	if m.State().Phase != "succeeded" {
		t.Fatal(m.State())
	}
	res = call("PUT", "/uploads/wrong?offset=invalid", strings.NewReader("bad"))
	res.Body.Close()
	if res.StatusCode != 400 {
		t.Fatal("bad offset accepted")
	}
	if browserDir != "" {
		data = makeWorkflowPackage(t, "browser-verification")
		newID, err := m.BeginUpload()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = m.UploadChunk(newID, 0, bytes.NewReader(data)); err != nil {
			t.Fatal(err)
		}
		if err = m.CompleteUpload(newID); err != nil {
			t.Fatal(err)
		}
		for deadline := time.Now().Add(3 * time.Second); m.State().Phase == "validating" && time.Now().Before(deadline); {
			time.Sleep(5 * time.Millisecond)
		}
		if m.State().Phase != "ready" {
			t.Fatal(m.State())
		}
		sample := filepath.Join(browserDir, "sample.tar")
		os.WriteFile(sample, data, 0600)
		info, _ := json.Marshal(map[string]string{"url": server.URL, "sample": sample})
		os.WriteFile(filepath.Join(browserDir, "address.json"), info, 0600)
		select {
		case <-done:
		case <-time.After(5 * time.Minute):
			t.Fatal("browser verification timed out")
		}
	}
}
