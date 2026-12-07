package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
	"github.com/goodrain/rainbond-security-center/backend/internal/httpapi"
)

func TestAuthorizedDatabaseChunkCanOutliveOrdinaryServerTimeout(t *testing.T) {
	console := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"code":200,"data":{"bean":{"is_enterprise_admin":true,"enterprise_id":"fixture-enterprise"}}}`))
	}))
	defer console.Close()
	manager, err := database.NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	id, err := manager.BeginUpload()
	if err != nil {
		t.Fatal(err)
	}
	source := New(Config{Gate: stubGate{allowed: true}, APIHandler: httpapi.NewDatabaseUpdateHandler(manager, console.URL, "fixture-enterprise")})
	if source.httpServer.ReadTimeout != 15*time.Second || source.httpServer.WriteTimeout != 15*time.Second {
		t.Fatal("ordinary API timeouts must remain bounded")
	}
	transport := httptest.NewUnstartedServer(source.httpServer.Handler)
	transport.Config.ReadTimeout = 200 * time.Millisecond
	transport.Config.WriteTimeout = 200 * time.Millisecond
	transport.Start()
	defer transport.Close()
	reader, writer := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer writer.Close()
		if _, err := writer.Write([]byte("first")); err != nil {
			return
		}
		time.Sleep(600 * time.Millisecond)
		writer.Write([]byte("second"))
	}()
	request, err := http.NewRequest(http.MethodPut, transport.URL+"/api/v1/database-updates/uploads/"+id+"?offset=0", reader)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", "region-fixture")
	request.Header.Set("X-Original-Authorization", "GRJWT admin-fixture")
	response, err := (&http.Client{Timeout: 3 * time.Second}).Do(request)
	if err != nil {
		reader.Close()
		<-done
		t.Fatal("authorized slow upload hit an ordinary API deadline:", err)
	}
	io.Copy(io.Discard, response.Body)
	response.Body.Close()
	<-done
	if response.StatusCode != http.StatusOK || manager.State().Offset != int64(len("firstsecond")) {
		t.Fatalf("slow body not fully received: status=%d offset=%d", response.StatusCode, manager.State().Offset)
	}
}
