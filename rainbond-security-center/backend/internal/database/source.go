package database

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var DefaultSources = map[string]string{"db": "ghcr.m.daocloud.io/aquasecurity/trivy-db:2", "java-db": "ghcr.m.daocloud.io/aquasecurity/trivy-java-db:1", "checks": "ghcr.m.daocloud.io/aquasecurity/trivy-checks:2"}

// FetchPackage uses only operator-configured sources; user requests cannot supply URLs.
func FetchPackage(ctx context.Context, filename string, sources map[string]string) error {
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyFromEnvironment, ResponseHeaderTimeout: 30 * time.Second}, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 10 || r.URL.Scheme != "https" || r.URL.User != nil {
			return errors.New("不安全的制品重定向")
		}
		return nil
	}}
	return fetchPackage(ctx, filename, sources, client)
}

func fetchPackage(ctx context.Context, filename string, sources map[string]string, client *http.Client) error {
	dir, e := os.MkdirTemp(filepath.Dir(filename), ".fetch-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(dir)
	content := map[string]ArtifactContent{}
	for _, kind := range kinds {
		source := sources[kind]
		host, repo, tag, e := parseSource(source)
		if e != nil {
			return e
		}
		base := "https://" + host + "/v2/" + repo
		manifest, e := ociGet(ctx, client, base+"/manifests/"+url.PathEscape(tag), 1<<20)
		if e != nil {
			return fmt.Errorf("获取 %s 制品失败", kind)
		}
		var m OCIManifest
		if e = json.Unmarshal(manifest, &m); e != nil {
			return e
		}
		if e = validateManifest(m, kind); e != nil {
			return e
		}
		config, e := ociGet(ctx, client, base+"/blobs/"+m.Config.Digest, 1<<20)
		if e != nil {
			return e
		}
		layer := filepath.Join(dir, kind+".tar.gz")
		f, e := os.OpenFile(layer, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if e != nil {
			return e
		}
		resp, e := ociResponse(ctx, client, base+"/blobs/"+m.Layers[0].Digest)
		if e == nil {
			var n int64
			n, e = io.Copy(f, io.LimitReader(resp.Body, DefaultLimits().LayerBytes+1))
			resp.Body.Close()
			if n > DefaultLimits().LayerBytes {
				e = errors.New("制品过大")
			}
		}
		ce := f.Close()
		if e != nil {
			return e
		}
		if ce != nil {
			return ce
		}
		content[kind] = ArtifactContent{LayerPath: layer, Manifest: manifest, Config: config, Source: source + "@" + digestBytes(manifest)}
	}
	f, e := os.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	e = WritePackage(ctx, f, content)
	ce := f.Close()
	if e != nil {
		_ = os.Remove(filename)
		return e
	}
	if ce != nil {
		_ = os.Remove(filename)
	}
	return ce
}
func parseSource(source string) (string, string, string, error) {
	if strings.Contains(source, "://") || strings.ContainsAny(source, "?#@ \\\r\n") {
		return "", "", "", errors.New("数据库源必须是带 tag 的 OCI 引用")
	}
	parts := strings.SplitN(source, "/", 2)
	if len(parts) != 2 {
		return "", "", "", errors.New("数据库源无效")
	}
	i := strings.LastIndex(parts[1], ":")
	if i < 1 {
		return "", "", "", errors.New("数据库源缺少 tag")
	}
	host, repo, tag := parts[0], parts[1][:i], parts[1][i+1:]
	if tag == "" || strings.Contains(repo, "..") {
		return "", "", "", errors.New("数据库源无效")
	}
	u, e := url.Parse("https://" + host)
	if e != nil || u.User != nil || u.Hostname() == "" {
		return "", "", "", errors.New("数据库源无效")
	}
	return host, repo, tag, nil
}
func ociGet(ctx context.Context, c *http.Client, address string, max int64) ([]byte, error) {
	r, e := ociResponse(ctx, c, address)
	if e != nil {
		return nil, e
	}
	defer r.Body.Close()
	b, e := io.ReadAll(io.LimitReader(r.Body, max+1))
	if e != nil {
		return nil, e
	}
	if int64(len(b)) > max {
		return nil, errors.New("制品元信息过大")
	}
	return b, nil
}
func ociResponse(ctx context.Context, c *http.Client, address string) (*http.Response, error) {
	req, e := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if e != nil {
		return nil, e
	}
	req.Header.Set("Accept", "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json")
	resp, e := c.Do(req)
	if e != nil {
		return nil, e
	}
	if resp.StatusCode == 401 {
		challenge := resp.Header.Get("WWW-Authenticate")
		resp.Body.Close()
		if !strings.HasPrefix(challenge, "Bearer ") {
			return nil, errors.New("不支持的制品认证")
		}
		params := map[string]string{}
		for _, part := range strings.Split(strings.TrimPrefix(challenge, "Bearer "), ",") {
			pair := strings.SplitN(strings.TrimSpace(part), "=", 2)
			if len(pair) == 2 {
				params[pair[0]] = strings.Trim(pair[1], "\"")
			}
		}
		realm, e := url.Parse(params["realm"])
		if e != nil || realm.Scheme != "https" || realm.Host == "" || realm.User != nil {
			return nil, errors.New("无效的制品认证服务")
		}
		q := realm.Query()
		for _, k := range []string{"service", "scope"} {
			if params[k] != "" {
				q.Set(k, params[k])
			}
		}
		realm.RawQuery = q.Encode()
		tokenReq, _ := http.NewRequestWithContext(ctx, http.MethodGet, realm.String(), nil)
		tokenResp, e := c.Do(tokenReq)
		if e != nil {
			return nil, e
		}
		defer tokenResp.Body.Close()
		var token struct {
			Token       string `json:"token"`
			AccessToken string `json:"access_token"`
		}
		if tokenResp.StatusCode != 200 || json.NewDecoder(io.LimitReader(tokenResp.Body, 1<<20)).Decode(&token) != nil {
			return nil, errors.New("无法获取公开制品访问授权")
		}
		if token.Token == "" {
			token.Token = token.AccessToken
		}
		if token.Token == "" {
			return nil, errors.New("制品访问授权为空")
		}
		req.Header.Set("Authorization", "Bearer "+token.Token)
		resp, e = c.Do(req)
		if e != nil {
			return nil, e
		}
	}
	if resp.StatusCode != 200 {
		resp.Body.Close()
		return nil, fmt.Errorf("制品服务返回 HTTP %d", resp.StatusCode)
	}
	return resp, nil
}
