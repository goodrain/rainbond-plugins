package router

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/ccfos/nightingale/v6/models"
	"github.com/ccfos/nightingale/v6/pkg/rainbondsso"
	"github.com/gin-gonic/gin"
)

type rainbondVerifier interface {
	Verify(context.Context, string) (rainbondsso.Identity, error)
}
type rainbondUserHooks struct {
	find   func(string) (*models.User, error)
	add    func(*models.User) error
	update func(*models.User) error
}

func mapRainbondUser(identity rainbondsso.Identity, hooks rainbondUserHooks) (*models.User, error) {
	denied := errors.New("Rainbond user association unavailable")
	if !identity.Valid() {
		return nil, denied
	}
	name := rainbondsso.SubjectUsername(identity.Enterprise, identity.UserID)
	user, err := hooks.find(name)
	if err != nil {
		return nil, denied
	}
	if user == nil {
		user = &models.User{Username: name, Nickname: identity.Username, Roles: models.AdminRole, CreateBy: "rainbond-sso", UpdateBy: "rainbond-sso"}
		if user.Verify() != nil || hooks.add(user) != nil || user.Id <= 0 {
			return nil, denied
		}
	} else {
		if user.Id <= 0 || user.Username != name || user.CreateBy != "rainbond-sso" {
			return nil, denied
		}
		if user.Nickname != identity.Username || user.Roles != models.AdminRole {
			user.Nickname, user.Roles, user.UpdateBy = identity.Username, models.AdminRole, "rainbond-sso"
			if hooks.update(user) != nil {
				return nil, denied
			}
		}
	}
	user.RolesLst = strings.Fields(user.Roles)
	user.Admin = user.IsAdmin()
	return user, nil
}

func (rt *Router) rainbondUser(identity rainbondsso.Identity) (*models.User, error) {
	if rt.rainbondUsers != nil {
		return mapRainbondUser(identity, *rt.rainbondUsers)
	}
	return mapRainbondUser(identity, rainbondUserHooks{
		find:   func(name string) (*models.User, error) { return models.UserGetByUsername(rt.Ctx, name) },
		add:    func(user *models.User) error { return user.Add(rt.Ctx) },
		update: func(user *models.User) error { return user.Update(rt.Ctx, []string{"nickname", "roles", "update_by"}) },
	})
}

// rainbondCredential never mistakes the Region API Authorization for a user
// credential, and never accepts a credential carried in an iframe URL.
func rainbondCredential(r *http.Request) string {
	values := []string{}
	if cookie, err := r.Cookie("token"); err == nil && cookie.Value != "" {
		values = append(values, cookie.Value)
	}
	for _, name := range []string{"Grauthorization", "X-Original-Authorization", "Authorization"} {
		value := r.Header.Get(name)
		if strings.HasPrefix(value, "GRJWT ") && len(value) > 6 {
			values = append(values, value[6:])
		}
	}
	if len(values) == 0 {
		return ""
	}
	for _, value := range values {
		if value != values[0] {
			return ""
		}
	}
	return values[0]
}

func rainbondFailure(c *gin.Context, status int) {
	message := "Rainbond authentication temporarily unavailable"
	state := "unavailable"
	switch status {
	case 401:
		message = "Rainbond login required"
		state = "expired"
	case 403:
		message = "Rainbond alarm access denied"
		state = "forbidden"
	case 404:
		message = "Rainbond authentication capability unavailable"
		state = "unsupported"
	}
	c.Header("Cache-Control", "no-store")
	c.Header("X-Rainbond-Auth-State", state)
	c.AbortWithStatusJSON(status, gin.H{"err": message})
}

func (rt *Router) rainbondAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		// Reuse only this request's already verified identity, never a cached grant.
		if _, ok := c.Get("rainbond_user"); ok {
			c.Next()
			return
		}
		credential := rainbondCredential(c.Request)
		if credential == "" {
			rainbondFailure(c, 401)
			return
		}
		if rt.RainbondSSO == nil {
			rainbondFailure(c, 503)
			return
		}
		identity, err := rt.RainbondSSO.Verify(c.Request.Context(), credential)
		if err != nil {
			rainbondFailure(c, rainbondsso.Status(err))
			return
		}
		user, err := rt.rainbondUser(identity)
		if err != nil {
			rainbondFailure(c, 503)
			return
		}
		c.Set("rainbond_user", user)
		c.Set("user", user)
		c.Set("userid", user.Id)
		c.Set("username", user.Username)
		c.Set("isadmin", user.IsAdmin())
		c.Header("Cache-Control", "no-store")
		c.Next()
	}
}

// The browser API group has one managed gate, including formerly anonymous
// query/share APIs. Machine /v1/n9e and push gateway routes are separate groups.
func (rt *Router) rainbondBrowserGate() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !rt.RainbondSSOEnabled || c.FullPath() == "/api/n9e/auth/mode" {
			c.Next()
			return
		}
		if strings.HasPrefix(c.FullPath(), "/api/n9e/auth/") && c.FullPath() != "/api/n9e/auth/perms" {
			rainbondFailure(c, 401)
			return
		}
		rt.rainbondAuth()(c)
	}
}

func (rt *Router) authModeGet(c *gin.Context) {
	mode := "local"
	if rt.RainbondSSOEnabled {
		mode = "rainbond"
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"err": "", "dat": gin.H{"protocol": 1, "mode": mode}})
}
