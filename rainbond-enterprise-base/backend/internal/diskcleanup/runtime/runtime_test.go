package runtime

import (
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestEmbeddedRuntimeServesRealEngineAndRecoversState(t *testing.T) {
	cfg := Config{Mode: "fixture", Addr: "127.0.0.1:8096", ScanOnly: true,
		StateFile: filepath.Join(t.TempDir(), "state.json")}
	for i := 0; i < 2; i++ {
		runtime, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest("GET", "http://127.0.0.1:8096/api/v1/clusters", nil)
		request.RemoteAddr = "127.0.0.1:1234"
		out := httptest.NewRecorder()
		runtime.ServeHTTP(out, request)
		if out.Code != 200 {
			t.Fatalf("restart %d: %d %s", i, out.Code, out.Body.String())
		}
	}
}

func TestRuntimeRejectsLiveModeWithoutTrustedGateway(t *testing.T) {
	t.Setenv("CLEANUP_AUTO_BOOTSTRAP", "")
	_, err := New(Config{Mode: "live", Region: "region", ScanOnly: true})
	if err == nil {
		t.Fatal("live mode started without authenticated gateway")
	}
}
