package database

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const ChunkBytes int64 = 4 << 20

var ErrBusy = errors.New("已有漏洞库任务进行中")

type Activator interface {
	Activate(context.Context, *Bundle) error
}
type State struct {
	FirstInstallAvailable bool       `json:"first_install_available"`
	OperationID           string     `json:"operation_id,omitempty"`
	ActiveOperationID     string     `json:"active_operation_id,omitempty"`
	Previous              *Bundle    `json:"previous,omitempty"`
	Enabled               bool       `json:"enabled"`
	Phase                 string     `json:"phase"`
	Message               string     `json:"message,omitempty"`
	UploadID              string     `json:"upload_id,omitempty"`
	Offset                int64      `json:"offset"`
	MaxChunkBytes         int64      `json:"max_chunk_bytes"`
	Active                *Bundle    `json:"active,omitempty"`
	Pending               *Bundle    `json:"pending,omitempty"`
	AppliedAt             *time.Time `json:"applied_at,omitempty"`
	OfficialDownloadURL   string     `json:"official_download_url,omitempty"`
}
type Manager struct {
	lockFile    *os.File
	closeOnce   sync.Once
	mu          sync.Mutex
	root        string
	state       State
	activator   Activator
	ctx         context.Context
	cancel      context.CancelFunc
	wg          sync.WaitGroup
	limits      Limits
	downloadURL string
}

func NewManager(root string, a Activator) (*Manager, error) {
	if !filepath.IsAbs(root) {
		return nil, errors.New("数据库存储目录必须是绝对路径")
	}
	if e := os.MkdirAll(filepath.Join(root, "bundles"), 0700); e != nil {
		return nil, e
	}
	lockFile, err := os.OpenFile(filepath.Join(root, ".manager.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(lockFile.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lockFile.Close()
		return nil, errors.New("漏洞库存储已由另一实例管理，请保持后端单副本")
	}
	initialized := false
	defer func() {
		if !initialized {
			_ = syscall.Flock(int(lockFile.Fd()), syscall.LOCK_UN)
			_ = lockFile.Close()
		}
	}()
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{lockFile: lockFile, root: root, activator: a, ctx: ctx, cancel: cancel, limits: DefaultLimits(), state: State{Enabled: true, Phase: "idle", MaxChunkBytes: ChunkBytes}}
	data, e := os.ReadFile(filepath.Join(root, "state.json"))
	if e == nil {
		if e = json.Unmarshal(data, &m.state); e != nil {
			cancel()
			return nil, errors.New("漏洞库管理状态损坏，请从备份恢复")
		}
		for _, b := range []*Bundle{m.state.Active, m.state.Pending, m.state.Previous} {
			if b != nil {
				if !validID(b.ID) {
					cancel()
					return nil, errors.New("漏洞库状态标识无效")
				}
				b.Dir = filepath.Join(root, "bundles", b.ID)
			}
		}
		if m.busy() {
			m.state.Phase = "failed"
			m.state.Message = "上次任务被中断，请检查扫描服务后重试"
			m.state.UploadID = ""
			m.state.Offset = 0
		}
	} else if !os.IsNotExist(e) {
		cancel()
		return nil, e
	}
	entries, _ := os.ReadDir(root)
	for _, entry := range entries {
		for _, prefix := range []string{"upload-", "online-", ".fetch-", ".validate-", ".state-"} {
			if strings.HasPrefix(entry.Name(), prefix) {
				_ = os.RemoveAll(filepath.Join(root, entry.Name()))
				break
			}
		}
	}
	m.state.Enabled = true
	m.state.MaxChunkBytes = ChunkBytes
	initialized = true
	return m, nil
}
func (m *Manager) Close() {
	m.closeOnce.Do(func() {
		m.cancel()
		m.wg.Wait()
		_ = syscall.Flock(int(m.lockFile.Fd()), syscall.LOCK_UN)
		_ = m.lockFile.Close()
	})
}
func (m *Manager) State() State {
	m.mu.Lock()
	defer m.mu.Unlock()
	raw, _ := json.Marshal(m.state)
	var s State
	json.Unmarshal(raw, &s)
	s.FirstInstallAvailable = false
	s.OfficialDownloadURL = m.downloadURL
	return s
}
func (m *Manager) SetDownloadURL(url string) { m.mu.Lock(); defer m.mu.Unlock(); m.downloadURL = url }
func (m *Manager) busy() bool {
	return m.state.Phase == "uploading" || m.state.Phase == "validating" || m.state.Phase == "applying" || m.state.Phase == "downloading" || m.state.Phase == "recovering" || m.state.Phase == "initializing"
}
func (m *Manager) save() error {
	raw, e := json.Marshal(m.state)
	if e != nil {
		return e
	}
	return atomicFile(filepath.Join(m.root, "state.json"), raw)
}
func atomicFile(name string, data []byte) error {
	f, e := os.CreateTemp(filepath.Dir(name), ".state-")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	if e = f.Chmod(0600); e == nil {
		_, e = f.Write(data)
	}
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(f.Name(), name)
}
func randomID() string {
	var b [16]byte
	if _, e := rand.Read(b[:]); e != nil {
		return ""
	}
	return hex.EncodeToString(b[:])
}
func validID(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, e := hex.DecodeString(s)
	return e == nil
}
func (m *Manager) BeginUpload() (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busy() {
		return "", ErrBusy
	}
	id := randomID()
	if id == "" {
		return "", errors.New("无法创建上传任务")
	}
	if e := os.WriteFile(filepath.Join(m.root, "upload-"+id), nil, 0600); e != nil {
		return "", e
	}
	m.state.Pending = nil
	m.state.UploadID = id
	m.state.Offset = 0
	m.state.Phase = "uploading"
	m.state.Message = "请上传更新包"
	if e := m.saveOperation(); e != nil {
		return "", e
	}
	return id, nil
}
func (m *Manager) CancelUpload() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.Phase != "uploading" {
		return ErrBusy
	}
	os.Remove(filepath.Join(m.root, "upload-"+m.state.UploadID))
	m.state.UploadID = ""
	m.state.Offset = 0
	m.state.Phase = "idle"
	m.state.Message = "上传已取消"
	return m.save()
}
func (m *Manager) UploadChunk(id string, offset int64, r io.Reader) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.Phase != "uploading" || id != m.state.UploadID {
		return 0, errors.New("上传任务已失效")
	}
	if offset != m.state.Offset {
		return m.state.Offset, errors.New("上传位置不一致，请重新上传")
	}
	data, e := io.ReadAll(io.LimitReader(r, ChunkBytes+1))
	if e != nil {
		return offset, e
	}
	if len(data) == 0 || int64(len(data)) > ChunkBytes || offset+int64(len(data)) > m.limits.PackageBytes {
		return offset, errors.New("上传大小超过限制")
	}
	f, e := os.OpenFile(filepath.Join(m.root, "upload-"+id), os.O_WRONLY, 0600)
	if e != nil {
		return offset, e
	}
	n, e := f.WriteAt(data, offset)
	ce := f.Close()
	if e != nil {
		return offset, e
	}
	if ce != nil {
		return offset, ce
	}
	m.state.Offset += int64(n)
	return m.state.Offset, nil
}
func (m *Manager) CompleteUpload(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.Phase != "uploading" || id != m.state.UploadID {
		return errors.New("上传任务已失效")
	}
	if m.state.Offset == 0 {
		return errors.New("更新包为空")
	}
	m.state.Phase = "validating"
	m.state.Message = "正在校验更新包"
	if e := m.saveOperation(); e != nil {
		return e
	}
	m.wg.Add(1)
	go func() { defer m.wg.Done(); m.validate(filepath.Join(m.root, "upload-"+id)) }()
	return nil
}
func (m *Manager) validate(filename string) {
	defer os.Remove(filename)
	dir, e := os.MkdirTemp(m.root, ".validate-")
	if e != nil {
		m.fail("无法准备更新空间")
		return
	}
	defer os.RemoveAll(dir)
	f, e := os.Open(filename)
	if e != nil {
		m.fail("无法读取更新包")
		return
	}
	b, e := ReadPackage(m.ctx, f, dir, m.limits)
	f.Close()
	if e != nil {
		m.fail(e.Error())
		return
	}
	destination := filepath.Join(m.root, "bundles", b.ID)
	if _, e = os.Stat(destination); os.IsNotExist(e) {
		if e = copyFile(m.ctx, filename, filepath.Join(dir, "package.tar")); e == nil {
			e = os.Rename(dir, destination)
		}
		if e != nil {
			m.fail("无法保存更新包，请检查存储空间")
			return
		}
	}
	b.Dir = destination
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state.Pending = b
	m.prune()
	m.state.UploadID = ""
	m.state.Offset = 0
	m.state.Phase = "ready"
	m.state.Message = "校验通过，点击更新漏洞库后启用"
	if e = m.save(); e != nil {
		m.state.Phase = "failed"
		m.state.Message = "无法保存更新状态，请检查持久化存储"
	}
}
func (m *Manager) fail(message string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state.Phase = "failed"
	m.state.Message = message
	m.state.UploadID = ""
	m.save()
}
func (m *Manager) Status(ctx context.Context) State {
	s := m.State()
	if s.Active == nil && s.Previous == nil && (s.Phase == "idle" || s.Phase == "ready" || s.Phase == "failed") {
		if installer, ok := m.activator.(interface{ CanInitialize(context.Context) error }); ok {
			check, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			s.FirstInstallAvailable = installer.CanInitialize(check) == nil
		}
	}
	return s
}
func (m *Manager) Initialize() error { return m.apply(true) }
func (m *Manager) Apply() error      { return m.apply(false) }
func (m *Manager) apply(first bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busy() {
		return ErrBusy
	}
	if m.state.Pending == nil {
		return errors.New("请先上传或获取更新包")
	}
	if m.activator == nil {
		return errors.New("扫描服务更新配置尚未就绪")
	}
	if first {
		if m.state.Active != nil || m.state.Previous != nil {
			return errors.New("已有在用或历史漏洞库，请使用正常更新")
		}
		if _, ok := m.activator.(interface {
			Initialize(context.Context, *Bundle) error
		}); !ok {
			return errors.New("首次启用配置尚未就绪")
		}
	}
	if m.state.Active != nil && m.state.Active.ID == m.state.Pending.ID {
		if _, err := os.Stat(filepath.Join(m.root, "activation.json")); os.IsNotExist(err) {
			m.state.Pending = nil
			m.state.Phase = "succeeded"
			m.state.Message = "这份漏洞库已启用，无需重复更新"
			return m.saveOperation()
		}
	}
	operationID := randomID()
	if operationID == "" {
		return errors.New("无法创建更新操作")
	}
	m.state.OperationID = operationID
	m.state.Phase = "applying"
	m.state.Message = "正在更新扫描服务并验证生效"
	if first {
		m.state.Phase = "initializing"
		m.state.Message = "正在首次初始化扫描服务；没有旧库可回退"
	}
	if e := m.saveOperation(); e != nil {
		return e
	}
	b := *m.state.Pending
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		ctx, cancel := context.WithTimeout(context.WithValue(m.ctx, activationOperationKey{}, operationID), 10*time.Minute)
		defer cancel()
		var activationErr error
		if first {
			activationErr = m.activator.(interface {
				Initialize(context.Context, *Bundle) error
			}).Initialize(ctx, &b)
		} else {
			activationErr = m.activator.Activate(ctx, &b)
		}
		if e := activationErr; e != nil {
			m.fail(e.Error())
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		now := time.Now().UTC()
		m.state.Previous = m.state.Active
		if m.state.Previous != nil {
			_ = os.Chtimes(m.state.Previous.Dir, now, now)
		}
		m.state.Active = &b
		m.state.ActiveOperationID = operationID
		m.state.Pending = nil
		m.state.AppliedAt = &now
		m.state.Phase = "succeeded"
		m.state.Message = "漏洞库更新成功；后续扫描使用新库，已有报告保持原样"
		if first {
			m.state.Message = "首次启用成功，扫描服务已就绪；后续可在本页面更新漏洞库"
		}
		if e := m.save(); e != nil {
			m.state.Phase = "failed"
			m.state.Message = "已启用新库，但更新状态保存失败，请检查存储"
		} else if commit, ok := m.activator.(interface{ Commit() error }); ok {
			if err := commit.Commit(); err != nil {
				m.state.Message = "漏洞库已启用，更新记录将在服务恢复时核对"
			}
		}
		m.prune()
	}()
	return nil
}
func (m *Manager) OpenPackage() (*os.File, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b := m.state.Pending
	if b == nil {
		b = m.state.Active
	}
	if b == nil {
		return nil, errors.New("暂无可下载的更新包")
	}
	return os.Open(filepath.Join(m.root, "bundles", b.ID, "package.tar"))
}
func (m *Manager) RegistryHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.WriteHeader(405)
			return
		}
		w.Header().Set("Docker-Distribution-API-Version", "registry/2.0")
		if r.URL.Path == "/v2/" || r.URL.Path == "/v2" {
			w.WriteHeader(200)
			return
		}
		p := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		if len(p) != 6 || p[0] != "v2" || p[1] != "security" || !validID(p[2]) {
			http.NotFound(w, r)
			return
		}
		kind := p[3]
		if _, ok := schemas[kind]; !ok {
			http.NotFound(w, r)
			return
		}
		dir := filepath.Join(m.root, "bundles", p[2])
		raw, e := os.ReadFile(filepath.Join(dir, "bundle.json"))
		if e != nil {
			http.NotFound(w, r)
			return
		}
		var b Bundle
		if json.Unmarshal(raw, &b) != nil {
			http.NotFound(w, r)
			return
		}
		a, ok := b.Artifacts[kind]
		if !ok {
			http.NotFound(w, r)
			return
		}
		name, digest, media := "", "", "application/octet-stream"
		switch p[4] {
		case "manifests":
			if p[5] == strconv.Itoa(a.Schema) || p[5] == a.ManifestDigest {
				name = "manifest.json"
				digest = a.ManifestDigest
				media = "application/vnd.oci.image.manifest.v1+json"
			}
		case "blobs":
			if p[5] == a.Layer.Digest {
				name = "layer.tar.gz"
				digest = a.Layer.Digest
			}
			if p[5] == a.Config.Digest {
				name = "config.json"
				digest = a.Config.Digest
			}
		}
		if name == "" {
			http.NotFound(w, r)
			return
		}
		// Large Java index layers must outlive the plugin API's ordinary 15s write timeout.
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Minute))
		w.Header().Set("Content-Type", media)
		w.Header().Set("Docker-Content-Digest", digest)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeFile(w, r, filepath.Join(dir, kind, name))
	})
}
func (m *Manager) DownloadOnline(fetch func(context.Context, string) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.busy() {
		return ErrBusy
	}
	m.state.Pending = nil
	m.state.Phase = "downloading"
	m.state.Message = "正在获取最新漏洞库更新包"
	if e := m.saveOperation(); e != nil {
		return e
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		filename := filepath.Join(m.root, "online-"+randomID())
		defer os.Remove(filename)
		ctx, cancel := context.WithTimeout(m.ctx, 30*time.Minute)
		defer cancel()
		if e := fetch(ctx, filename); e != nil {
			m.fail("下载失败，请检查联网或使用离线更新包")
			return
		}
		m.validate(filename)
	}()
	return nil
}

// Call while holding mu. Interrupted task starts must remain retryable after a
// full/read-only volume; the active bundle is never removed by this path.
func (m *Manager) saveOperation() error {
	if err := m.save(); err != nil {
		if m.state.UploadID != "" {
			_ = os.Remove(filepath.Join(m.root, "upload-"+m.state.UploadID))
		}
		m.state.Phase = "failed"
		m.state.Message = "无法保存更新状态，请检查存储空间后重试"
		m.state.UploadID = ""
		m.state.Offset = 0
		return errors.New(m.state.Message)
	}
	return nil
}

// Keep active, pending and the preceding successful bundle. A one-hour grace
// period protects scan jobs still downloading a previous immutable reference.
func (m *Manager) prune() {
	keep := map[string]bool{}
	for _, bundle := range []*Bundle{m.state.Active, m.state.Pending, m.state.Previous} {
		if bundle != nil {
			keep[bundle.ID] = true
		}
	}
	if raw, err := os.ReadFile(filepath.Join(m.root, "activation.json")); err == nil {
		var journal activationSnapshot
		if json.Unmarshal(raw, &journal) == nil && validID(journal.TargetID) {
			keep[journal.TargetID] = true
		}
	}
	entries, err := os.ReadDir(filepath.Join(m.root, "bundles"))
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || !validID(entry.Name()) || keep[entry.Name()] {
			continue
		}
		info, err := entry.Info()
		if err == nil && info.ModTime().Before(time.Now().Add(-time.Hour)) {
			_ = os.RemoveAll(filepath.Join(m.root, "bundles", entry.Name()))
		}
	}
}

// StartRecovery keeps the HTTP service and read-only OCI endpoint available
// while a previous operation is being restored. The prior durable commit record
// stays untouched until Recover has reconciled it.
func (m *Manager) StartRecovery(recoverer interface{ Recover(context.Context) error }) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	raw, err := os.ReadFile(filepath.Join(m.root, "activation.json"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if m.busy() {
		return ErrBusy
	}
	var journal activationSnapshot
	if json.Unmarshal(raw, &journal) != nil {
		return errors.New("未完成更新的恢复记录损坏")
	}
	committed := m.state.Phase == "succeeded" && m.state.Active != nil && m.state.Active.ID == journal.TargetID && journal.OperationID != "" && m.state.ActiveOperationID == journal.OperationID
	m.state.Phase = "recovering"
	m.state.Message = "正在恢复上次未完成的漏洞库更新"
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		ctx, cancel := context.WithTimeout(m.ctx, 2*time.Minute)
		defer cancel()
		if err := recoverer.Recover(ctx); err != nil {
			m.fail("上次更新自动恢复尚未完成，请联系平台管理员检查扫描服务")
			return
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		if committed {
			m.state.Phase = "succeeded"
			m.state.Message = "漏洞库启用记录已核对"
		} else if journal.FirstInstall {
			m.state.Phase = "failed"
			m.state.Message = "上次首次启用中断，扫描服务已停止，数据保留；可重试同一包，没有旧库可回退"
		} else if m.state.Pending != nil {
			m.state.Phase = "ready"
			m.state.Message = "上次更新已回退，原漏洞库已确认恢复，可重新选择更新"
		} else {
			m.state.Phase = "idle"
			m.state.Message = "上次更新已回退，原漏洞库已确认恢复"
		}
		if err := m.save(); err != nil {
			m.state.Phase = "failed"
			m.state.Message = "扫描服务已恢复，但更新记录保存失败，请检查存储"
		}
	}()
	return nil
}
