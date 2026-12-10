package router

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ccfos/nightingale/v6/models"
	"github.com/ccfos/nightingale/v6/pkg/rainbondsso"
	"github.com/gin-gonic/gin"
)

type verifyFunc func(context.Context, string) (rainbondsso.Identity, error)

func (f verifyFunc) Verify(c context.Context, value string) (rainbondsso.Identity, error) {
	return f(c, value)
}

func verifiedIdentity() rainbondsso.Identity {
	return rainbondsso.Identity{Protocol: 1, UserID: 1, Username: "fixture-admin", Enterprise: "enterprise", Region: "region", PluginID: "rainbond-enterprise-alarm", AppID: "app", Access: true, Role: "Admin"}
}

func TestManagedIdentityUsesScopedUsernameWithoutTakingOverLocalIDs(t *testing.T) {
	identity := verifiedIdentity()
	var saved *models.User
	hooks := rainbondUserHooks{
		find: func(name string) (*models.User, error) {
			if name != rainbondsso.SubjectUsername(identity.Enterprise, identity.UserID) {
				t.Fatal("unscoped lookup")
			}
			return nil, nil
		},
		add:    func(user *models.User) error { saved = user; user.Id = 9; return nil },
		update: func(*models.User) error { t.Fatal("existing local account changed"); return nil },
	}
	user, err := mapRainbondUser(identity, hooks)
	if err != nil || user.Id != 9 || saved.Id == identity.UserID || saved.Password != "" || saved.CreateBy != "rainbond-sso" || saved.Roles != models.AdminRole {
		t.Fatal("unsafe managed mapping", err)
	}
	hooks.find = func(string) (*models.User, error) {
		return &models.User{Id: 1, Username: saved.Username, CreateBy: "local"}, nil
	}
	if _, err := mapRainbondUser(identity, hooks); err == nil {
		t.Fatal("local account taken over")
	}
	identity.Role = "Standard"
	if _, err := mapRainbondUser(identity, hooks); err == nil {
		t.Fatal("non-admin received admin access")
	}
}

func TestExistingManagedUserKeepsItsIDAndUpdatesOnlyManagedProfile(t *testing.T) {
	identity := verifiedIdentity()
	stored := &models.User{Id: 29, Username: rainbondsso.SubjectUsername(identity.Enterprise, identity.UserID), Nickname: "old", Roles: models.AdminRole, CreateBy: "rainbond-sso"}
	updates := 0
	hooks := rainbondUserHooks{find: func(string) (*models.User, error) { return stored, nil }, add: func(*models.User) error { t.Fatal("duplicate user created"); return nil }, update: func(*models.User) error { updates++; return nil }}
	user, err := mapRainbondUser(identity, hooks)
	if err != nil || user.Id != 29 || user.Nickname != identity.Username || updates != 1 {
		t.Fatal("existing association not preserved")
	}
	if _, err := mapRainbondUser(identity, hooks); err != nil || updates != 1 {
		t.Fatal("unchanged identity was rewritten")
	}
	hooks.find = func(string) (*models.User, error) { return nil, errors.New("private-database-error") }
	if _, err := mapRainbondUser(identity, hooks); err == nil || strings.Contains(err.Error(), "private-") {
		t.Fatal("database error leaked")
	}
}

func TestManagedBrowserAuthIgnoresQueryTokenAndRegionCredential(t *testing.T) {
	gin.SetMode(gin.TestMode)
	calls := 0
	rt := &Router{RainbondSSOEnabled: true, RainbondSSO: verifyFunc(func(context.Context, string) (rainbondsso.Identity, error) { calls++; return verifiedIdentity(), nil })}
	router := gin.New()
	router.GET("/profile", rt.auth(), func(c *gin.Context) { c.Status(200) })
	r := httptest.NewRequest("GET", "/profile?token=synthetic-query", nil)
	r.Header.Set("Authorization", "Token synthetic-region")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != 401 || calls != 0 {
		t.Fatal("query or Region credential accepted")
	}
}

func TestManagedModeAndLocalLoginBoundary(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rt := &Router{RainbondSSOEnabled: true}
	router := gin.New()
	router.GET("/mode", rt.authModeGet)
	router.POST("/login", rt.jwtMock(), func(c *gin.Context) { t.Fatal("native password login reached") })
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/mode", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"mode":"rainbond"`) {
		t.Fatal("managed mode unavailable")
	}
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("POST", "/login", nil))
	if w.Code != 401 {
		t.Fatal("managed login fell back to password")
	}
	rt.RainbondSSOEnabled = false
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("GET", "/mode", nil))
	if !strings.Contains(w.Body.String(), `"mode":"local"`) {
		t.Fatal("ordinary mode changed")
	}
}

func TestManagedAuthenticationFailureCarriesNoPrivateDataAndMarksItsState(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for status, state := range map[int]string{401: "expired", 403: "forbidden", 404: "unsupported", 503: "unavailable"} {
		router := gin.New()
		router.GET("/failed", func(c *gin.Context) { rainbondFailure(c, status) })
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("GET", "/failed", nil))
		if w.Code != status || w.Header().Get("X-Rainbond-Auth-State") != state || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("authentication failure could not be distinguished from a business response")
		}
	}
}

func TestMissingManagedVerifierFailsClosed(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	rt := &Router{RainbondSSOEnabled: true}
	router.GET("/profile", rt.auth(), func(c *gin.Context) { t.Fatal("unconfigured managed mode opened") })
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/profile", nil)
	r.AddCookie(&http.Cookie{Name: "token", Value: "synthetic-fixture"})
	router.ServeHTTP(w, r)
	if w.Code != 503 {
		t.Fatal("missing platform verifier did not fail closed")
	}
}

func TestManagedRequestRechecksPermissionAndPreservesMappedIdentity(t *testing.T) {
	gin.SetMode(gin.TestMode)
	calls, creates := 0, 0
	allowed := true
	rt := &Router{RainbondSSOEnabled: true}
	rt.RainbondSSO = verifyFunc(func(_ context.Context, value string) (rainbondsso.Identity, error) {
		calls++
		if value != "synthetic-fixture" {
			t.Fatal("wrong current credential")
		}
		if !allowed {
			return rainbondsso.Identity{}, errors.New("private-upstream-detail")
		}
		return verifiedIdentity(), nil
	})
	var saved *models.User
	rt.rainbondUsers = &rainbondUserHooks{find: func(string) (*models.User, error) { return saved, nil }, add: func(user *models.User) error { creates++; user.Id = 19; saved = user; return nil }, update: func(*models.User) error { return nil }}
	router := gin.New()
	pages := router.Group("/api/n9e")
	pages.Use(rt.rainbondBrowserGate())
	pages.GET("/profile", rt.auth(), rt.user(), func(c *gin.Context) {
		if c.MustGet("userid").(int64) != 19 || !c.MustGet("isadmin").(bool) {
			t.Fatal("unverified or bare ID used")
		}
		c.Status(200)
	})
	pages.POST("/auth/callback", func(c *gin.Context) { t.Fatal("independent SSO token issued") })
	pages.GET("/auth/perms", func(c *gin.Context) { c.Status(200) })
	router.POST("/v1/n9e/heartbeat", func(c *gin.Context) { c.Status(204) })
	request := func(method, path string, credential bool) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		if credential {
			r.AddCookie(&http.Cookie{Name: "token", Value: "synthetic-fixture"})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	for i := 0; i < 2; i++ {
		if w := request("GET", "/api/n9e/profile", true); w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("managed profile unavailable")
		}
	}
	if calls != 2 || creates != 1 {
		t.Fatal("identity was cached or recreated")
	}
	if w := request("GET", "/api/n9e/auth/perms", true); w.Code != 200 {
		t.Fatal("authenticated permission descriptions were blocked as login")
	}
	allowed = false
	w := request("GET", "/api/n9e/profile", true)
	if w.Code != 503 || strings.Contains(w.Body.String(), "private-") {
		t.Fatal("revoked/failed validation did not close")
	}
	if w := request("POST", "/api/n9e/auth/callback", true); w.Code != 401 {
		t.Fatal("native callback was available")
	}
	if w := request("POST", "/v1/n9e/heartbeat", false); w.Code != 204 {
		t.Fatal("browser gate changed machine routes")
	}
}

func TestCredentialSelectionDoesNotTrustConflictingPrincipals(t *testing.T) {
	for _, name := range []string{"Grauthorization", "X-Original-Authorization", "Authorization"} {
		r := httptest.NewRequest("GET", "/", nil)
		r.Header.Set(name, "GRJWT fixture-one")
		if rainbondCredential(r) != "fixture-one" {
			t.Fatal("supported user header unavailable")
		}
		r.AddCookie(&http.Cookie{Name: "token", Value: "fixture-two"})
		if rainbondCredential(r) != "" {
			t.Fatal("conflicting user identities accepted")
		}
	}
}

func TestManagedMappingFailureNeverDisclosesStorageDetails(t *testing.T) {
	identity := verifiedIdentity()
	for _, operation := range []string{"add", "update", "invalid-id"} {
		hooks := rainbondUserHooks{find: func(name string) (*models.User, error) {
			if operation == "update" {
				return &models.User{Id: 9, Username: name, CreateBy: "rainbond-sso"}, nil
			}
			return nil, nil
		}, add: func(user *models.User) error {
			if operation == "invalid-id" {
				return nil
			}
			return errors.New("private-add-error")
		}, update: func(*models.User) error { return errors.New("private-update-error") }}
		if _, err := mapRainbondUser(identity, hooks); err == nil || strings.Contains(err.Error(), "private-") {
			t.Fatal("unsafe local failure")
		}
	}
}
