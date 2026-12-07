// Package database manages portable Trivy database bundles. Database layers are
// OCI data artifacts: they are never executed as container images.
package database

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

const ScannerVersion = "0.71.1"

var kinds = []string{"db", "java-db", "checks"}
var mediaTypes = map[string]string{"db": "application/vnd.aquasec.trivy.db.layer.v1.tar+gzip", "java-db": "application/vnd.aquasec.trivy.javadb.layer.v1.tar+gzip", "checks": "application/vnd.cncf.openpolicyagent.layer.v1.tar+gzip"}
var schemas = map[string]int{"db": 2, "java-db": 1, "checks": 2}

type Limits struct {
	PackageBytes, LayerBytes, ExpandedBytes int64
	Entries                                 int
}

func DefaultLimits() Limits { return Limits{6 << 30, 4 << 30, 24 << 30, 30000} }

type Metadata struct {
	Version                             int
	UpdatedAt, NextUpdate, DownloadedAt time.Time
}
type Descriptor struct {
	MediaType   string            `json:"mediaType"`
	Digest      string            `json:"digest"`
	Size        int64             `json:"size"`
	Annotations map[string]string `json:"annotations,omitempty"`
}
type OCIManifest struct {
	SchemaVersion int               `json:"schemaVersion"`
	MediaType     string            `json:"mediaType"`
	Config        Descriptor        `json:"config"`
	Layers        []Descriptor      `json:"layers"`
	Annotations   map[string]string `json:"annotations,omitempty"`
}
type Artifact struct {
	Schema         int        `json:"schema"`
	ManifestDigest string     `json:"manifest_digest"`
	Layer          Descriptor `json:"layer"`
	Config         Descriptor `json:"config"`
	UpdatedAt      time.Time  `json:"updated_at,omitempty"`
	NextUpdate     time.Time  `json:"next_update,omitempty"`
	Source         string     `json:"source,omitempty"`
}
type Bundle struct {
	Format         int                 `json:"format"`
	ScannerVersion string              `json:"scanner_version"`
	Artifacts      map[string]Artifact `json:"artifacts"`
	ID             string              `json:"id,omitempty"`
	Dir            string              `json:"-"`
}
type ArtifactContent struct {
	Layer            []byte
	LayerPath        string
	Manifest, Config []byte
	Source           string
}

func digestBytes(data []byte) string {
	h := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(h[:])
}
func fileDigest(filename string) (string, int64, error) {
	f, e := os.Open(filename)
	if e != nil {
		return "", 0, e
	}
	defer f.Close()
	h := sha256.New()
	n, e := io.Copy(h, f)
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), n, e
}
func validDigest(s string) bool {
	if len(s) != 71 || !strings.HasPrefix(s, "sha256:") {
		return false
	}
	_, e := hex.DecodeString(s[7:])
	return e == nil
}

// WritePackage writes a streaming tar; file-backed layers keep Java DBs out of RAM.
func WritePackage(ctx context.Context, w io.Writer, contents map[string]ArtifactContent) error {
	tmp, e := os.MkdirTemp("", "trivy-package-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(tmp)
	b := Bundle{Format: 1, ScannerVersion: ScannerVersion, Artifacts: map[string]Artifact{}}
	for _, kind := range kinds {
		c, ok := contents[kind]
		if !ok {
			return fmt.Errorf("缺少 %s 数据", kind)
		}
		dir := filepath.Join(tmp, kind)
		if e = os.MkdirAll(dir, 0700); e != nil {
			return e
		}
		layer := c.LayerPath
		if layer == "" {
			layer = filepath.Join(dir, "layer.tar.gz")
			if e = os.WriteFile(layer, c.Layer, 0600); e != nil {
				return e
			}
		}
		hash, size, e := fileDigest(layer)
		if e != nil {
			return e
		}
		meta, e := inspectLayer(ctx, layer, kind, DefaultLimits())
		if e != nil {
			return e
		}
		config := c.Config
		if len(config) == 0 {
			config = []byte("{}")
		}
		manifest := c.Manifest
		if len(manifest) == 0 {
			m := OCIManifest{SchemaVersion: 2, MediaType: "application/vnd.oci.image.manifest.v1+json", Config: Descriptor{MediaType: "application/vnd.oci.image.config.v1+json", Digest: digestBytes(config), Size: int64(len(config))}, Layers: []Descriptor{{MediaType: mediaTypes[kind], Digest: hash, Size: size, Annotations: map[string]string{"org.opencontainers.image.title": "layer.tar.gz"}}}}
			if kind == "checks" {
				m.Annotations = map[string]string{"org.opencontainers.image.version": "2.0.0"}
			}
			manifest, _ = json.Marshal(m)
		}
		var m OCIManifest
		if e = json.Unmarshal(manifest, &m); e != nil {
			return e
		}
		if e = validateManifest(m, kind); e != nil {
			return e
		}
		if m.Layers[0].Digest != hash || m.Layers[0].Size != size || m.Config.Digest != digestBytes(config) || m.Config.Size != int64(len(config)) {
			return errors.New("制品摘要与内容不一致")
		}
		if e = os.WriteFile(filepath.Join(dir, "manifest.json"), manifest, 0600); e != nil {
			return e
		}
		if e = os.WriteFile(filepath.Join(dir, "config.json"), config, 0600); e != nil {
			return e
		}
		if layer != filepath.Join(dir, "layer.tar.gz") {
			if e = copyFile(ctx, layer, filepath.Join(dir, "layer.tar.gz")); e != nil {
				return e
			}
		}
		b.Artifacts[kind] = Artifact{Schema: schemas[kind], ManifestDigest: digestBytes(manifest), Layer: m.Layers[0], Config: m.Config, UpdatedAt: meta.UpdatedAt, NextUpdate: meta.NextUpdate, Source: c.Source}
	}
	raw, e := json.Marshal(b)
	if e != nil {
		return e
	}
	if e = os.WriteFile(filepath.Join(tmp, "bundle.json"), raw, 0600); e != nil {
		return e
	}
	tw := tar.NewWriter(w)
	defer tw.Close()
	names := []string{"bundle.json"}
	for _, k := range kinds {
		for _, n := range []string{"manifest.json", "config.json", "layer.tar.gz"} {
			names = append(names, k+"/"+n)
		}
	}
	for _, n := range names {
		if e = ctx.Err(); e != nil {
			return e
		}
		f, e := os.Open(filepath.Join(tmp, filepath.FromSlash(n)))
		if e != nil {
			return e
		}
		info, e := f.Stat()
		if e != nil {
			f.Close()
			return e
		}
		e = tw.WriteHeader(&tar.Header{Name: n, Size: info.Size(), Mode: 0600})
		if e == nil {
			_, e = io.Copy(tw, &contextReader{ctx, f})
		}
		f.Close()
		if e != nil {
			return e
		}
	}
	return tw.Close()
}
func validateManifest(m OCIManifest, kind string) error {
	if m.SchemaVersion != 2 || len(m.Layers) != 1 || m.Layers[0].MediaType != mediaTypes[kind] || !validDigest(m.Config.Digest) || !validDigest(m.Layers[0].Digest) || m.Config.Size < 0 || m.Config.Size > 1<<20 || m.Layers[0].Size <= 0 {
		return errors.New("不支持的数据库制品格式")
	}
	if kind == "checks" && !strings.HasPrefix(m.Annotations["org.opencontainers.image.version"], "2.") {
		return errors.New("检查规则需使用兼容的主版本 2")
	}
	return nil
}
func ReadPackage(ctx context.Context, r io.Reader, dir string, limits Limits) (*Bundle, error) {
	lr := &io.LimitedReader{R: &contextReader{ctx, r}, N: limits.PackageBytes + 1}
	tr := tar.NewReader(lr)
	allowed := map[string]bool{"bundle.json": true}
	for _, k := range kinds {
		for _, n := range []string{"manifest.json", "config.json", "layer.tar.gz"} {
			allowed[k+"/"+n] = true
		}
	}
	seen := map[string]bool{}
	for {
		h, e := tr.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return nil, errors.New("更新包无法读取或已损坏")
		}
		if !allowed[h.Name] || seen[h.Name] || h.Typeflag != tar.TypeReg || h.Size < 0 {
			return nil, errors.New("更新包含重复、不支持或不安全的文件")
		}
		max := int64(1 << 20)
		if strings.HasSuffix(h.Name, "layer.tar.gz") {
			max = limits.LayerBytes
		}
		if h.Size > max {
			return nil, errors.New("更新包文件过大")
		}
		seen[h.Name] = true
		target := filepath.Join(dir, filepath.FromSlash(h.Name))
		if e = os.MkdirAll(filepath.Dir(target), 0700); e != nil {
			return nil, e
		}
		f, e := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return nil, e
		}
		_, e = io.Copy(f, tr)
		ce := f.Close()
		if e != nil {
			return nil, e
		}
		if ce != nil {
			return nil, ce
		}
	}
	if lr.N <= 0 || len(seen) != len(allowed) {
		return nil, errors.New("更新包大小超限或内容不完整")
	}
	raw, e := os.ReadFile(filepath.Join(dir, "bundle.json"))
	if e != nil {
		return nil, e
	}
	var b Bundle
	if e = json.Unmarshal(raw, &b); e != nil || b.Format != 1 || b.ScannerVersion != ScannerVersion || len(b.Artifacts) != len(kinds) {
		return nil, errors.New("更新包不兼容当前扫描器版本")
	}
	for _, kind := range kinds {
		a, ok := b.Artifacts[kind]
		if !ok || a.Schema != schemas[kind] {
			return nil, errors.New("数据库格式版本不兼容")
		}
		manifest, e := os.ReadFile(filepath.Join(dir, kind, "manifest.json"))
		if e != nil {
			return nil, e
		}
		var m OCIManifest
		if e = json.Unmarshal(manifest, &m); e != nil {
			return nil, e
		}
		if e = validateManifest(m, kind); e != nil {
			return nil, e
		}
		if digestBytes(manifest) != a.ManifestDigest || a.Layer.Digest != m.Layers[0].Digest || a.Config.Digest != m.Config.Digest {
			return nil, errors.New("制品清单校验失败")
		}
		for _, item := range []struct {
			name string
			desc Descriptor
		}{{"config.json", m.Config}, {"layer.tar.gz", m.Layers[0]}} {
			hash, n, e := fileDigest(filepath.Join(dir, kind, item.name))
			if e != nil {
				return nil, e
			}
			if hash != item.desc.Digest || n != item.desc.Size {
				return nil, errors.New("更新包校验失败，请重新下载")
			}
		}
		meta, e := inspectLayer(ctx, filepath.Join(dir, kind, "layer.tar.gz"), kind, limits)
		if e != nil {
			return nil, e
		}
		if kind != "checks" && (!meta.UpdatedAt.Equal(a.UpdatedAt) || !meta.NextUpdate.Equal(a.NextUpdate)) {
			return nil, errors.New("漏洞库时间与包清单不一致")
		}
	}
	b.ID = strings.TrimPrefix(digestBytes(raw), "sha256:")
	b.Dir = dir
	return &b, nil
}
func inspectLayer(ctx context.Context, filename, kind string, limits Limits) (Metadata, error) {
	f, e := os.Open(filename)
	if e != nil {
		return Metadata{}, e
	}
	defer f.Close()
	gz, e := gzip.NewReader(f)
	if e != nil {
		return Metadata{}, errors.New("数据库压缩层已损坏")
	}
	defer gz.Close()
	lr := &io.LimitedReader{R: &contextReader{ctx, gz}, N: limits.ExpandedBytes + 1}
	tr := tar.NewReader(lr)
	seen := map[string]bool{}
	var meta Metadata
	hasDB, hasRules := false, false
	for count := 0; ; count++ {
		h, e := tr.Next()
		if e == io.EOF {
			break
		}
		if e != nil {
			return meta, errors.New("数据库压缩层无法展开")
		}
		name := strings.TrimPrefix(h.Name, "./")
		if h.Typeflag == tar.TypeDir && (name == "" || name == ".") {
			continue
		}
		if count >= limits.Entries || name == "" || strings.Contains(name, "\\") || strings.HasPrefix(name, "/") || name == ".." || strings.HasPrefix(name, "../") || path.Clean(name) != strings.TrimSuffix(name, "/") || seen[name] || h.Size < 0 {
			return meta, errors.New("数据库压缩层包含不安全的路径或过多文件")
		}
		seen[name] = true
		if h.Typeflag == tar.TypeDir {
			continue
		}
		if h.Typeflag != tar.TypeReg {
			return meta, errors.New("数据库压缩层不允许链接或特殊文件")
		}
		if name == "metadata.json" {
			if h.Size > 64<<10 {
				return meta, errors.New("元信息过大")
			}
			data, e := io.ReadAll(tr)
			if e != nil {
				return meta, e
			}
			if e = json.Unmarshal(data, &meta); e != nil {
				return meta, errors.New("数据库元信息无效")
			}
		}
		if (kind == "db" && name == "trivy.db") || (kind == "java-db" && name == "trivy-java.db") {
			hasDB = h.Size > 0
		}
		if kind == "checks" && strings.HasPrefix(name, "policies/kubernetes/") && strings.HasSuffix(name, ".rego") {
			hasRules = true
		}
		if _, e = io.Copy(io.Discard, tr); e != nil {
			return meta, e
		}
		if lr.N <= 0 {
			return meta, errors.New("数据库展开大小超过限制")
		}
	}
	// Drain through gzip EOF to verify the gzip checksum, not just the tar EOF.
	if _, e = io.Copy(io.Discard, lr); e != nil || lr.N <= 0 {
		return meta, errors.New("数据库压缩层校验失败或展开过大")
	}
	if kind == "checks" {
		if !hasRules {
			return meta, errors.New("检查规则内容不完整")
		}
		return meta, nil
	}
	if !hasDB || meta.Version != schemas[kind] || meta.UpdatedAt.IsZero() || meta.NextUpdate.Before(meta.UpdatedAt) {
		return meta, errors.New("数据库文件、格式或更新时间无效")
	}
	return meta, nil
}
func copyFile(ctx context.Context, src, dst string) error {
	in, e := os.Open(src)
	if e != nil {
		return e
	}
	defer in.Close()
	out, e := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	_, e = io.Copy(out, &contextReader{ctx, in})
	ce := out.Close()
	if e != nil {
		return e
	}
	return ce
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r *contextReader) Read(p []byte) (int, error) {
	if e := r.ctx.Err(); e != nil {
		return 0, e
	}
	return r.r.Read(p)
}
