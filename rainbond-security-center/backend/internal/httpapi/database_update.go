package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
)

// Database updates have their own verified administrator check. Licensing and a
// client-supplied role flag are not substitutes for user authorization.
func NewDatabaseUpdateHandler(manager *database.Manager, consoleURL, enterpriseID string, verifiedEnterprise ...func() string) http.Handler {
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	parsed, e := url.Parse(consoleURL)
	validConsole := e == nil && parsed.Host != "" && parsed.User == nil && parsed.RawQuery == "" && parsed.Fragment == "" && (parsed.Scheme == "http" || parsed.Scheme == "https")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if manager == nil {
			writeError(w, 503, "漏洞库更新尚未启用")
			return
		}
		// Console preserves the user's credential here before Region authentication
		// replaces Authorization. This is still untrusted input: only the fixed
		// Console response below can establish administrator and enterprise scope.
		auth := strings.TrimSpace(r.Header.Get("X-Original-Authorization"))
		if auth == "" {
			auth = strings.TrimSpace(r.Header.Get("Authorization"))
		}
		if !validConsole || auth == "" || len(auth) > 16384 {
			writeError(w, 403, "仅企业管理员可以管理漏洞库更新")
			return
		}
		expectedEnterprise := strings.TrimSpace(enterpriseID)
		if expectedEnterprise == "" && len(verifiedEnterprise) > 0 && verifiedEnterprise[0] != nil {
			expectedEnterprise = strings.TrimSpace(verifiedEnterprise[0]())
		}
		if expectedEnterprise == "" {
			writeError(w, 503, "漏洞库更新的企业访问范围尚未配置，请联系平台管理员")
			return
		}
		req, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, strings.TrimRight(consoleURL, "/")+"/console/users/details", nil)
		req.Header.Set("Authorization", auth)
		resp, err := client.Do(req)
		if err != nil {
			writeError(w, 503, "暂时无法验证管理员身份，请稍后重试")
			return
		}
		var payload struct {
			Code int `json:"code"`
			Data struct {
				Bean struct {
					Admin        bool   `json:"is_enterprise_admin"`
					EnterpriseID string `json:"enterprise_id"`
				} `json:"bean"`
			} `json:"data"`
		}
		err = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload)
		resp.Body.Close()
		if err != nil || resp.StatusCode != 200 || payload.Code != 200 || !payload.Data.Bean.Admin || payload.Data.Bean.EnterpriseID != expectedEnterprise {
			writeError(w, 403, "仅企业管理员可以管理漏洞库更新")
			return
		}
		route := strings.TrimPrefix(r.URL.Path, "/api/v1/database-updates")
		result := func(err error) {
			if err != nil {
				writeError(w, 409, err.Error())
				return
			}
			writeJSON(w, 200, apiResponse{Code: 200, Message: "success", Data: manager.State()})
		}
		switch {
		case route == "" && r.Method == http.MethodGet:
			writeJSON(w, 200, apiResponse{Code: 200, Message: "success", Data: manager.Status(r.Context())})
		case route == "/uploads" && r.Method == http.MethodPost:
			_, err := manager.BeginUpload()
			result(err)
		case route == "/uploads" && r.Method == http.MethodDelete:
			result(manager.CancelUpload())
		case strings.HasPrefix(route, "/uploads/"):
			parts := strings.Split(strings.TrimPrefix(route, "/uploads/"), "/")
			if len(parts) == 1 && r.Method == http.MethodPut {
				offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
				if err != nil || offset < 0 {
					writeError(w, 400, "上传位置无效")
					return
				}
				// Only a verified upload chunk receives a longer transfer window.
				// Extend writes too, so the response can follow a slow request body.
				deadline := time.Now().Add(time.Minute)
				controller := http.NewResponseController(w)
				_ = controller.SetReadDeadline(deadline)
				_ = controller.SetWriteDeadline(deadline)
				r.Body = http.MaxBytesReader(w, r.Body, database.ChunkBytes)
				_, err = manager.UploadChunk(parts[0], offset, r.Body)
				result(err)
				return
			}
			if len(parts) == 2 && parts[1] == "complete" && r.Method == http.MethodPost {
				result(manager.CompleteUpload(parts[0]))
				return
			}
			writeError(w, 405, "method not allowed")
		case route == "/initialize" && r.Method == http.MethodPost:
			result(manager.Initialize())
		case route == "/apply" && r.Method == http.MethodPost:
			result(manager.Apply())
		case route == "/online" && r.Method == http.MethodPost:
			result(manager.DownloadOnline(func(ctx context.Context, filename string) error {
				return database.FetchPackage(ctx, filename, database.DefaultSources)
			}))
		case route == "/package" && r.Method == http.MethodGet:
			f, err := manager.OpenPackage()
			if err != nil {
				writeError(w, 404, "暂无可下载的更新包，请先在线获取或上传更新包")
				return
			}
			defer f.Close()
			info, err := f.Stat()
			if err != nil {
				writeError(w, 500, "更新包暂时无法读取")
				return
			}
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Minute))
			w.Header().Set("Content-Type", "application/x-tar")
			w.Header().Set("Content-Disposition", `attachment; filename="rainbond-security-database.tar"`)
			http.ServeContent(w, r, info.Name(), info.ModTime(), f)
		default:
			writeError(w, 405, "method not allowed")
		}
	})
}
