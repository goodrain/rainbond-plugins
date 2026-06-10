package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/furutachiKurea/kb-adapter-rbdplugin/api/handler"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/internal/testutil"
	"github.com/furutachiKurea/kb-adapter-rbdplugin/service"
	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

// capability_id: rainbond.kb-adapter.backup-repo.api
func TestBackupRepoMutationRoutes(t *testing.T) {
	e := echo.New()
	setupRouter(e.Group("/v1"), handler.NewHandler(service.New(testutil.NewFakeClient())))

	createBody := []byte(`{
		"name": "team-prod",
		"storageProviderRef": "s3",
		"accessMethod": "Tool",
		"volumeCapacity": "100Gi",
		"pvReclaimPolicy": "Retain",
		"config": {
			"bucket": "rainbond-backup",
			"endpoint": "https://s3.example.com",
			"region": "cn-hangzhou"
		},
		"credential": {
			"name": "team-prod-secret",
			"namespace": "rbd-plugins"
		},
		"secrets": {
			"accessKeyId": "ak",
			"secretAccessKey": "sk"
		}
	}`)
	assertRouteStatus(t, e, http.MethodPost, "/v1/backuprepos", createBody, http.StatusOK)

	updateBody := []byte(`{
		"storageProviderRef": "s3",
		"accessMethod": "Tool",
		"volumeCapacity": "200Gi",
		"pvReclaimPolicy": "Retain",
		"config": {
			"bucket": "rainbond-backup-new",
			"endpoint": "https://s3.example.com",
			"region": "cn-beijing"
		},
		"credential": {
			"name": "team-prod-secret",
			"namespace": "rbd-plugins"
		}
	}`)
	assertRouteStatus(t, e, http.MethodPut, "/v1/backuprepos/team-prod", updateBody, http.StatusOK)
	assertRouteStatus(t, e, http.MethodDelete, "/v1/backuprepos/team-prod", nil, http.StatusOK)
}

func assertRouteStatus(t *testing.T, e *echo.Echo, method, target string, body []byte, want int) {
	t.Helper()

	req := httptest.NewRequest(method, target, bytes.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()

	e.ServeHTTP(rec, req)

	require.Equal(t, want, rec.Code, rec.Body.String())
}
