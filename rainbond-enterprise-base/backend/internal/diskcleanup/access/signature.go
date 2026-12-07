package access

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

type Claims struct {
	Issuer     string `json:"issuer"`
	Actor      string `json:"actor"`
	Enterprise string `json:"enterprise"`
	Region     string `json:"region"`
	Permission string `json:"permission"`
	Method     string `json:"method"`
	Path       string `json:"path"`
	BodyHash   string `json:"bodyHash"`
	RequestKey string `json:"requestKey"`
	IssuedAt   int64  `json:"issuedAt"`
}
type Principal struct {
	Actor      string `json:"actor"`
	Enterprise string `json:"enterprise"`
	Region     string `json:"region"`
}
type principalKey struct{}

func FromContext(ctx context.Context) Principal {
	v, _ := ctx.Value(principalKey{}).(Principal)
	return v
}
func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, principalKey{}, p)
}

type Validator struct {
	Key    []byte
	Region string
	Now    func() time.Time
}

func (v Validator) Authorize(r *http.Request) bool {
	encoded := r.Header.Get("X-Cleanup-Context")
	signature := r.Header.Get("X-Cleanup-Signature")
	if len(v.Key) < 32 || len(encoded) == 0 || len(encoded) > 8192 || len(signature) != 64 {
		return false
	}
	mac := hmac.New(sha256.New, v.Key)
	_, _ = mac.Write([]byte(encoded))
	provided, err := hex.DecodeString(signature)
	if err != nil || !hmac.Equal(mac.Sum(nil), provided) {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return false
	}
	var c Claims
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&c) != nil {
		return false
	}
	now := time.Now()
	if v.Now != nil {
		now = v.Now()
	}
	age := now.Unix() - c.IssuedAt
	if c.Issuer != "rainbond-console" || c.Permission != "cluster-admin" || c.Actor == "" || c.Enterprise == "" || c.Region != v.Region || c.Method != r.Method || c.Path != r.URL.RequestURI() || c.RequestKey != r.Header.Get("Idempotency-Key") || age > 120 || age < -30 {
		return false
	}
	if strings.HasPrefix(r.URL.Path, "/api/v1/clusters/") {
		parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/v1/clusters/"), "/")
		if len(parts) == 0 || parts[0] != c.Region {
			return false
		}
	}
	var body []byte
	if r.Body != nil {
		body, err = io.ReadAll(io.LimitReader(r.Body, (1<<20)+1))
		if err != nil {
			return false
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
	}
	if len(body) > 1<<20 {
		return false
	}
	digest := sha256.Sum256(body)
	if c.BodyHash != hex.EncodeToString(digest[:]) {
		return false
	}
	*r = *r.WithContext(WithPrincipal(r.Context(), Principal{Actor: c.Actor, Enterprise: c.Enterprise, Region: c.Region}))
	return true
}
