package database

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOnlineFetchCreatesPortableOfflinePackage(t *testing.T) {
	fixture, e := ReadPackage(context.Background(), bytes.NewReader(testPackage(t)), t.TempDir(), DefaultLimits())
	if e != nil {
		t.Fatal(e)
	}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		if len(parts) != 5 || parts[0] != "v2" || parts[1] != "security" {
			http.NotFound(w, r)
			return
		}
		a, ok := fixture.Artifacts[parts[2]]
		if !ok {
			http.NotFound(w, r)
			return
		}
		filename := "manifest.json"
		if parts[3] == "blobs" {
			if parts[4] == a.Layer.Digest {
				filename = "layer.tar.gz"
			} else if parts[4] == a.Config.Digest {
				filename = "config.json"
			} else {
				http.NotFound(w, r)
				return
			}
		}
		http.ServeFile(w, r, filepath.Join(fixture.Dir, parts[2], filename))
	}))
	defer server.Close()
	sources := map[string]string{}
	for _, kind := range kinds {
		sources[kind] = strings.TrimPrefix(server.URL, "https://") + "/security/" + kind + ":2"
	}
	output := filepath.Join(t.TempDir(), "update.tar")
	if e = fetchPackage(context.Background(), output, sources, server.Client()); e != nil {
		t.Fatal(e)
	}
	f, _ := os.Open(output)
	defer f.Close()
	got, e := ReadPackage(context.Background(), f, t.TempDir(), DefaultLimits())
	if e != nil {
		t.Fatal(e)
	}
	if got.Artifacts["db"].ManifestDigest != fixture.Artifacts["db"].ManifestDigest {
		t.Fatal("manifest changed while copying")
	}
}
func TestOCIPublicAuthenticationAndErrors(t *testing.T) {
	var address string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			json.NewEncoder(w).Encode(map[string]string{"token": "fixture-access"})
		case "/denied":
			http.Error(w, "denied", 403)
		case "/big":
			w.Write([]byte("too large"))
		default:
			if r.Header.Get("Authorization") == "Bearer fixture-access" {
				w.Write([]byte("ok"))
			} else {
				w.Header().Set("WWW-Authenticate", `Bearer realm="`+address+`/token",service="registry",scope="repository:db:pull"`)
				w.WriteHeader(401)
			}
		}
	}))
	defer server.Close()
	address = server.URL
	got, e := ociGet(context.Background(), server.Client(), address+"/manifest", 16)
	if e != nil || string(got) != "ok" {
		t.Fatalf("auth: %q %v", got, e)
	}
	if _, e = ociGet(context.Background(), server.Client(), address+"/denied", 16); e == nil {
		t.Fatal("accepted 403")
	}
	if _, e = ociGet(context.Background(), server.Client(), address+"/big", 2); e == nil {
		t.Fatal("accepted oversized metadata")
	}
	for _, source := range []string{"http://bad/db:2", "db", "host/db", "host/a/../db:2", "user@host/db:2", "host/db:2?query"} {
		if _, _, _, e = parseSource(source); e == nil {
			t.Fatal("accepted", source)
		}
	}
	if _, _, _, e = parseSource("registry.example:5000/security/db:2"); e != nil {
		t.Fatal(e)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, e = ociGet(canceled, server.Client(), address+"/manifest", 16); e == nil {
		t.Fatal("ignored canceled request")
	}
}
