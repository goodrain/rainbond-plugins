package access

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ConsoleSession validates an existing administrator session through the configured
// Console. It is only enabled for standalone, read-only deployments.
type ConsoleSession struct {
	URL, Enterprise, Region string
	PublicOrigin            string
	Client                  *http.Client
}

func (c ConsoleSession) Authorize(r *http.Request) bool {
	if c.Enterprise == "" || c.Region == "" {
		return false
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		origin, err := url.Parse(r.Header.Get("Origin"))
		if err != nil || !validOrigin(origin) {
			return false
		}
		if c.PublicOrigin != "" {
			trusted, err := url.Parse(c.PublicOrigin)
			if err != nil || !validOrigin(trusted) || origin.Scheme != trusted.Scheme || origin.Host != trusted.Host {
				return false
			}
		} else if origin.Host != r.Host {
			return false
		}
	}
	cookie, err := r.Cookie("token")
	if err != nil || cookie.Value == "" || len(cookie.Value) > 8192 {
		return false
	}
	base, err := url.Parse(c.URL)
	if err != nil || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || (base.Scheme != "http" && base.Scheme != "https") {
		return false
	}
	if strings.HasPrefix(r.URL.Path, "/api/v1/clusters/") && strings.Split(strings.TrimPrefix(r.URL.Path, "/api/v1/clusters/"), "/")[0] != c.Region {
		return false
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, strings.TrimRight(c.URL, "/")+"/console/users/details", nil)
	if err != nil {
		return false
	}
	req.Header.Set("Authorization", "GRJWT "+cookie.Value)
	client := c.Client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return false
	}
	var body struct {
		Code int `json:"code"`
		Data struct {
			Bean struct {
				ID         json.Number `json:"user_id"`
				Enterprise string      `json:"enterprise_id"`
				Admin      bool        `json:"is_enterprise_admin"`
			} `json:"bean"`
		} `json:"data"`
	}
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&body) != nil || body.Code != 200 || !body.Data.Bean.Admin || body.Data.Bean.Enterprise != c.Enterprise || body.Data.Bean.ID.String() == "" {
		return false
	}
	*r = *r.WithContext(WithPrincipal(r.Context(), Principal{Actor: body.Data.Bean.ID.String(), Enterprise: c.Enterprise, Region: c.Region}))
	return true
}

// Only origin syntax is accepted, never paths, userinfo or proxy-supplied headers.
func validOrigin(u *url.URL) bool {
	return (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" && u.User == nil && u.Opaque == "" && u.Path == "" && u.RawQuery == "" && !u.ForceQuery && u.Fragment == ""
}
