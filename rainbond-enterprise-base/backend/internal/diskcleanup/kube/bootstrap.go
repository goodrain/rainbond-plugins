package kube

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/goodrain/rainbond-plugins/rainbond-enterprise-base/backend/internal/diskcleanup/cleanup"
)

const GatewaySecretName = "rainbond-disk-gateway"

var bootstrapName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]*[a-z0-9])?$`)
var bootstrapScope = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
var ErrBootstrap = errors.New("plugin authentication initialization unavailable")

type gatewaySecret struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Type       string `json:"type"`
	Metadata   struct {
		Name        string            `json:"name"`
		Namespace   string            `json:"namespace"`
		Annotations map[string]string `json:"annotations"`
	} `json:"metadata"`
	Data map[string][]byte `json:"data"`
}

// EnsureGateway creates installation-owned authentication only. It never updates
// an existing Secret or accesses repository credentials or business data.
func (p *Provider) EnsureGateway(ctx context.Context, namespace, enterprise string, legacyKey ...[]byte) ([]byte, error) {
	if len(namespace) > 63 || !bootstrapName.MatchString(namespace) || !bootstrapScope.MatchString(enterprise) || !bootstrapScope.MatchString(p.region) {
		return nil, ErrBootstrap
	}
	collection := "/api/v1/namespaces/" + namespace + "/secrets"
	var secret gatewaySecret
	err := p.get(ctx, collection+"/"+GatewaySecretName, &secret)
	if errors.Is(err, cleanup.ErrNotFound) {
		raw := make([]byte, 32)
		if _, err = rand.Read(raw); err != nil {
			return nil, ErrBootstrap
		}
		secret.APIVersion, secret.Kind, secret.Type = "v1", "Secret", "Opaque"
		secret.Metadata.Name, secret.Metadata.Namespace = GatewaySecretName, namespace
		secret.Metadata.Annotations = map[string]string{"cleanup.rainbond.io/enterprise": enterprise, "cleanup.rainbond.io/region": p.region}
		secret.Data = map[string][]byte{"key": []byte(hex.EncodeToString(raw))}
		if len(legacyKey) > 0 {
			existing := []byte(strings.TrimSpace(string(legacyKey[0])))
			if len(existing) < 32 || len(existing) > 4096 {
				return nil, ErrBootstrap
			}
			secret.Data["key"] = append([]byte(nil), existing...)
		}
		var created gatewaySecret
		err = p.request(ctx, http.MethodPost, collection, secret, &created)
		if errors.Is(err, cleanup.ErrConflict) {
			// Another starting replica won. Read and validate its key, never overwrite it.
			err = p.get(ctx, collection+"/"+GatewaySecretName, &created)
		}
		secret = created
	}
	if err != nil || secret.Metadata.Name != GatewaySecretName || secret.Metadata.Namespace != namespace ||
		secret.Metadata.Annotations["cleanup.rainbond.io/enterprise"] != enterprise || secret.Metadata.Annotations["cleanup.rainbond.io/region"] != p.region {
		return nil, ErrBootstrap
	}
	key := []byte(strings.TrimSpace(string(secret.Data["key"])))
	if len(key) < 32 || len(key) > 4096 {
		return nil, ErrBootstrap
	}
	return key, nil
}
