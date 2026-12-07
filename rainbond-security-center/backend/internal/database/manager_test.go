package database

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
)

type activationStub struct {
	fail  bool
	calls int
}

func (a *activationStub) Activate(_ context.Context, b *Bundle) error {
	a.calls++
	if a.fail {
		return errors.New("test activation failed")
	}
	return nil
}
func waitState(t *testing.T, m *Manager, want string) State {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		s := m.State()
		if s.Phase == want {
			return s
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("state %+v, wanted %s", m.State(), want)
	return State{}
}
func TestManagerUploadApplyRollbackAndRestart(t *testing.T) {
	root := t.TempDir()
	a := &activationStub{}
	m, e := NewManager(root, a)
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	id, e := m.BeginUpload()
	if e != nil {
		t.Fatal(e)
	}
	p := testPackage(t)
	if _, e = m.UploadChunk(id, 1, bytes.NewReader(p)); e == nil {
		t.Fatal("accepted wrong offset")
	}
	if _, e = m.UploadChunk(id, 0, bytes.NewReader(p)); e != nil {
		t.Fatal(e)
	}
	if e = m.CompleteUpload(id); e != nil {
		t.Fatal(e)
	}
	s := waitState(t, m, "ready")
	if s.Active != nil {
		t.Fatal("upload must not activate")
	}
	if e = m.Apply(); e != nil {
		t.Fatal(e)
	}
	s = waitState(t, m, "succeeded")
	if s.Active == nil || a.calls != 1 {
		t.Fatal(s)
	}
	m.Close()
	restart, e := NewManager(root, a)
	if e != nil {
		t.Fatal(e)
	}
	defer restart.Close()
	if restart.State().Active.ID != s.Active.ID {
		t.Fatal("lost state on restart")
	}
	m = restart
	// Re-uploading the same bundle is a no-op, including its activation timestamp.
	id, _ = m.BeginUpload()
	m.UploadChunk(id, 0, bytes.NewReader(p))
	m.CompleteUpload(id)
	waitState(t, m, "ready")
	before := m.State().AppliedAt
	if err := m.Apply(); err != nil {
		t.Fatal(err)
	}
	if a.calls != 1 || m.State().Pending != nil || !m.State().AppliedAt.Equal(*before) {
		t.Fatal("same bundle was applied again")
	}
	content := map[string]ArtifactContent{}
	for _, kind := range kinds {
		content[kind] = ArtifactContent{Layer: testLayer(t, kind), Source: "next-revision"}
	}
	var next bytes.Buffer
	if err := WritePackage(context.Background(), &next, content); err != nil {
		t.Fatal(err)
	}
	id, _ = m.BeginUpload()
	m.UploadChunk(id, 0, bytes.NewReader(next.Bytes()))
	m.CompleteUpload(id)
	waitState(t, m, "ready")
	a.fail = true
	if e = m.Apply(); e != nil {
		t.Fatal(e)
	}
	s = waitState(t, m, "failed")
	if s.Active == nil {
		t.Fatal("failed update lost old active bundle")
	}
}
func TestRegistryAndPackageDownload(t *testing.T) {
	m, e := NewManager(t.TempDir(), &activationStub{})
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	id, _ := m.BeginUpload()
	m.UploadChunk(id, 0, bytes.NewReader(testPackage(t)))
	m.CompleteUpload(id)
	s := waitState(t, m, "ready")
	b := s.Pending
	handler := m.RegistryHandler()
	for _, test := range []struct {
		method, path string
		code         int
	}{{"GET", "/v2/", 200}, {"PUT", "/v2/", 405}, {"GET", "/v2/security/" + b.ID + "/db/manifests/2", 200}, {"GET", "/v2/security/" + b.ID + "/db/blobs/" + b.Artifacts["db"].Layer.Digest, 200}, {"GET", "/v2/security/" + b.ID + "/db/manifests/other", 404}, {"GET", "/v2/security/../../etc/passwd", 404}} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(test.method, test.path, nil))
		if rec.Code != test.code {
			t.Fatalf("%s %s: %d", test.method, test.path, rec.Code)
		}
	}
	r, e := m.OpenPackage()
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	data, _ := io.ReadAll(r)
	if len(data) == 0 {
		t.Fatal("empty download")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v2/security/"+b.ID+"/db/manifests/2", nil))
	if rec.Header().Get("Docker-Content-Digest") != b.Artifacts["db"].ManifestDigest {
		t.Fatal("manifest digest absent")
	}
}

func TestUploadCancellationLimitsAndOnlineDownload(t *testing.T) {
	m, e := NewManager(t.TempDir(), nil)
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	m.SetDownloadURL("https://downloads.example/security")
	if m.State().OfficialDownloadURL == "" {
		t.Fatal("download entry absent")
	}
	if _, e = m.OpenPackage(); e == nil {
		t.Fatal("download before package should fail")
	}
	if e = m.Apply(); e == nil {
		t.Fatal("apply before package should fail")
	}
	if e = m.CancelUpload(); e == nil {
		t.Fatal("cancel without upload should fail")
	}
	id, _ := m.BeginUpload()
	if _, e = m.BeginUpload(); e != ErrBusy {
		t.Fatal("concurrent upload accepted")
	}
	if e = m.CompleteUpload(id); e == nil {
		t.Fatal("empty package accepted")
	}
	if _, e = m.UploadChunk("wrong", 0, bytes.NewReader([]byte("bad"))); e == nil {
		t.Fatal("wrong upload accepted")
	}
	if _, e = m.UploadChunk(id, 0, bytes.NewReader(make([]byte, ChunkBytes+1))); e == nil {
		t.Fatal("large chunk accepted")
	}
	if e = m.CancelUpload(); e != nil {
		t.Fatal(e)
	}
	id, _ = m.BeginUpload()
	m.UploadChunk(id, 0, bytes.NewReader([]byte("invalid tar")))
	m.CompleteUpload(id)
	waitState(t, m, "failed")
	if e = m.DownloadOnline(func(context.Context, string) error { return errors.New("offline") }); e != nil {
		t.Fatal(e)
	}
	waitState(t, m, "failed")
	data := testPackage(t)
	if e = m.DownloadOnline(func(_ context.Context, name string) error { return os.WriteFile(name, data, 0600) }); e != nil {
		t.Fatal(e)
	}
	waitState(t, m, "ready")
	if e = m.Apply(); e == nil {
		t.Fatal("activation without cluster configuration accepted")
	}
}
func TestManagerRejectsCorruptStateAndHandlesInterruptedUpload(t *testing.T) {
	if _, e := NewManager("relative", nil); e == nil {
		t.Fatal("relative state dir accepted")
	}
	root := t.TempDir()
	os.WriteFile(filepath.Join(root, "state.json"), []byte("broken"), 0600)
	if _, e := NewManager(root, nil); e == nil {
		t.Fatal("corrupt state accepted")
	}
	raw, _ := json.Marshal(State{Phase: "applying", Active: &Bundle{ID: "../escape"}})
	os.WriteFile(filepath.Join(root, "state.json"), raw, 0600)
	if _, e := NewManager(root, nil); e == nil {
		t.Fatal("invalid active path accepted")
	}
	raw, _ = json.Marshal(State{Phase: "uploading", UploadID: "incomplete", Offset: 500})
	os.WriteFile(filepath.Join(root, "state.json"), raw, 0600)
	m, e := NewManager(root, nil)
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	if m.State().Phase != "failed" {
		t.Fatal("interrupted operation not surfaced")
	}
}

func TestManagerSingleWriterStorageFailureAndRetention(t *testing.T) {
	root := t.TempDir()
	m, e := NewManager(root, nil)
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	if other, e := NewManager(root, nil); e == nil {
		other.Close()
		t.Fatal("multiple writers accepted")
	}
	os.Mkdir(filepath.Join(root, "state.json"), 0700)
	if _, e = m.BeginUpload(); e == nil {
		t.Fatal("state persistence failure ignored")
	}
	if m.State().Phase != "failed" {
		t.Fatal("failed task start left manager busy")
	}
	os.Remove(filepath.Join(root, "state.json"))
	if _, e = m.BeginUpload(); e != nil {
		t.Fatal("not retryable:", e)
	}
	m.CancelUpload()
	active, old, fresh := strings.Repeat("a", 64), strings.Repeat("b", 64), strings.Repeat("c", 64)
	for _, id := range []string{active, old, fresh} {
		os.Mkdir(filepath.Join(root, "bundles", id), 0700)
	}
	before := time.Now().Add(-2 * time.Hour)
	os.Chtimes(filepath.Join(root, "bundles", active), before, before)
	os.Chtimes(filepath.Join(root, "bundles", old), before, before)
	m.mu.Lock()
	m.state.Active = &Bundle{ID: active}
	m.prune()
	m.mu.Unlock()
	if _, e = os.Stat(filepath.Join(root, "bundles", active)); e != nil {
		t.Fatal("removed active bundle")
	}
	if _, e = os.Stat(filepath.Join(root, "bundles", old)); !os.IsNotExist(e) {
		t.Fatal("old unused bundle retained")
	}
	if _, e = os.Stat(filepath.Join(root, "bundles", fresh)); e != nil {
		t.Fatal("grace period ignored")
	}
}
func TestRollbackPreservesLoadedLibraryWithoutUpstream(t *testing.T) {
	s := rollbackSettings(activationSnapshot{HadDatabase: true, ServerEnv: []corev1.EnvVar{{Name: "TRIVY_SKIP_DB_UPDATE", Value: "false"}, {Name: "KEEP", Value: "yes"}}})
	if len(s.ServerEnv) != 2 || s.ServerEnv[1].Name != "TRIVY_SKIP_DB_UPDATE" || s.ServerEnv[1].Value != "true" {
		t.Fatal("rollback may require internet")
	}
}

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
}

func (w *deadlineRecorder) SetWriteDeadline(value time.Time) error { w.deadline = value; return nil }
func TestRegistryAllowsLargeDatabaseTransfers(t *testing.T) {
	m, err := NewManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	id, _ := m.BeginUpload()
	_, err = m.UploadChunk(id, 0, bytes.NewReader(testPackage(t)))
	if err != nil {
		t.Fatal(err)
	}
	if err = m.CompleteUpload(id); err != nil {
		t.Fatal(err)
	}
	state := waitState(t, m, "ready")
	w := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	m.RegistryHandler().ServeHTTP(w, httptest.NewRequest("HEAD", "/v2/security/"+state.Pending.ID+"/java-db/blobs/"+state.Pending.Artifacts["java-db"].Layer.Digest, nil))
	if w.Code != 200 || w.deadline.Before(time.Now().Add(20*time.Minute)) {
		t.Fatal("large OCI transfer still limited by short API timeout")
	}
}

type recoveryProbe struct {
	root            string
	entered, finish chan struct{}
	err             error
	diskPhase       string
}

func (p *recoveryProbe) Recover(ctx context.Context) error {
	data, _ := os.ReadFile(filepath.Join(p.root, "state.json"))
	var state State
	json.Unmarshal(data, &state)
	p.diskPhase = state.Phase
	close(p.entered)
	select {
	case <-p.finish:
	case <-ctx.Done():
		return ctx.Err()
	}
	if p.err == nil {
		os.Remove(filepath.Join(p.root, "activation.json"))
	}
	return p.err
}
func TestStartupRecoveryKeepsEndpointsAvailableAndDurableCommitIdentity(t *testing.T) {
	for _, committed := range []bool{false, true} {
		t.Run(map[bool]string{false: "interrupted", true: "committed"}[committed], func(t *testing.T) {
			root := t.TempDir()
			m, err := NewManager(root, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer m.Close()
			operation := "operation-current"
			snapshot, _ := json.Marshal(activationSnapshot{OperationID: operation, TargetID: strings.Repeat("d", 64)})
			os.WriteFile(filepath.Join(root, "activation.json"), snapshot, 0600)
			m.mu.Lock()
			m.state.Phase = "applying"
			if committed {
				m.state.Phase = "succeeded"
				m.state.Active = &Bundle{ID: strings.Repeat("d", 64)}
				m.state.ActiveOperationID = operation
			}
			if err = m.save(); err != nil {
				t.Fatal(err)
			}
			if !committed {
				m.state.Phase = "failed"
			}
			m.mu.Unlock()
			p := &recoveryProbe{root: root, entered: make(chan struct{}), finish: make(chan struct{})}
			if err = m.StartRecovery(p); err != nil {
				t.Fatal(err)
			}
			<-p.entered
			if m.State().Phase != "recovering" {
				t.Fatal("recovery not visible")
			}
			if _, err = m.BeginUpload(); err != ErrBusy {
				t.Fatal("new upload allowed during recovery")
			}
			expected := "applying"
			if committed {
				expected = "succeeded"
			}
			if p.diskPhase != expected {
				t.Fatal("recovery overwrote durable commit evidence")
			}
			close(p.finish)
			want := "idle"
			if committed {
				want = "succeeded"
			}
			waitState(t, m, want)
		})
	}
}
func TestStartupRecoveryFailureIsVisibleAndKeepsJournal(t *testing.T) {
	root := t.TempDir()
	m, err := NewManager(root, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	os.WriteFile(filepath.Join(root, "activation.json"), []byte(`{"operation_id":"interrupted"}`), 0600)
	p := &recoveryProbe{root: root, entered: make(chan struct{}), finish: make(chan struct{}), err: errors.New("failed")}
	close(p.finish)
	if err = m.StartRecovery(p); err != nil {
		t.Fatal(err)
	}
	waitState(t, m, "failed")
	if _, err = os.Stat(filepath.Join(root, "activation.json")); err != nil {
		t.Fatal("failed recovery deleted journal")
	}
}
