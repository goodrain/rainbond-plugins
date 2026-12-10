package router

import (
	"context"
	"fmt"
	"github.com/toolkits/pkg/str"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/ccfos/nightingale/v6/models"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt"
	"github.com/toolkits/pkg/ginx"
)

type AccessDetails struct {
	AccessUuid   string
	UserIdentity string
	IAMUsername  string
	IAMNickname  string
}

func (rt *Router) handleProxyUser(c *gin.Context) *models.User {
	headerUserNameKey := rt.HTTP.ProxyAuth.HeaderUserNameKey
	username := c.GetHeader(headerUserNameKey)
	if username == "" {
		ginx.Bomb(http.StatusUnauthorized, "unauthorized")
	}

	user, err := models.UserGetByUsername(rt.Ctx, username)
	if err != nil {
		ginx.Bomb(http.StatusInternalServerError, err.Error())
	}

	if user == nil {
		now := time.Now().Unix()
		user = &models.User{
			Username: username,
			Nickname: username,
			Roles:    strings.Join(rt.HTTP.ProxyAuth.DefaultRoles, " "),
			CreateAt: now,
			UpdateAt: now,
			CreateBy: "system",
			UpdateBy: "system",
		}
		err = user.Add(rt.Ctx)
		if err != nil {
			ginx.Bomb(http.StatusInternalServerError, err.Error())
		}
	}
	return user
}

func (rt *Router) proxyAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		user := rt.handleProxyUser(c)
		c.Set("userid", user.Id)
		c.Set("username", user.Username)
		c.Next()
	}
}

func (rt *Router) jwtAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		metadata, err := rt.extractTokenMetadata(c.Request)
		if err != nil {
			ginx.Bomb(http.StatusUnauthorized, "unauthorized")
		}

		userIdentity := metadata.UserIdentity

		// ${userid}-${username}
		arr := strings.SplitN(userIdentity, "-", 2)
		if len(arr) != 2 {
			ginx.Bomb(http.StatusUnauthorized, "unauthorized")
		}

		userid, err := strconv.ParseInt(arr[0], 10, 64)
		if err != nil {
			ginx.Bomb(http.StatusUnauthorized, "unauthorized")
		}

		c.Set("userid", userid)
		c.Set("username", arr[1])
		c.Set("iam_username", metadata.IAMUsername)
		c.Set("iam_nickname", metadata.IAMNickname)

		c.Next()
	}
}

func (rt *Router) auth() gin.HandlerFunc {
	if rt.RainbondSSOEnabled {
		return rt.rainbondAuth()
	}
	if rt.HTTP.ProxyAuth.Enable {
		return rt.proxyAuth()
	} else {
		return rt.jwtAuth()
	}
}

// if proxy auth is enabled, mock jwt login/logout/refresh request
func (rt *Router) jwtMock() gin.HandlerFunc {
	return func(c *gin.Context) {
		if rt.RainbondSSOEnabled {
			rainbondFailure(c, http.StatusUnauthorized)
			return
		}
		if !rt.HTTP.ProxyAuth.Enable {
			c.Next()
			return
		}
		if strings.Contains(c.FullPath(), "logout") {
			ginx.Bomb(http.StatusBadRequest, "logout is not supported when proxy auth is enabled")
		}
		user := rt.handleProxyUser(c)
		ginx.NewRender(c).Data(gin.H{
			"user":          user,
			"access_token":  "",
			"refresh_token": "",
		}, nil)
		c.Abort()
	}
}

func (rt *Router) user() gin.HandlerFunc {
	return func(c *gin.Context) {
		if rt.RainbondSSOEnabled {
			if _, ok := c.Get("rainbond_user"); !ok {
				rainbondFailure(c, http.StatusUnauthorized)
				return
			}
			c.Next()
			return
		}
		userid := c.MustGet("userid").(int64)
		username := c.MustGet("username").(string)
		iamUsername := c.MustGet("iam_username").(string)
		iamNickname := c.MustGet("iam_nickname").(string)

		user, err := models.UserGetById(rt.Ctx, userid)
		if err != nil {
			ginx.Bomb(http.StatusUnauthorized, "unauthorized")
		}

		if user == nil {
			// 默认密码为iam用户名
			if iamUsername == "" {
				iamUsername = username
			}
			if iamNickname == "" {
				iamNickname = username
			}
			password, err := models.CryptoPass(rt.Ctx, iamUsername)
			if err != nil {
				ginx.Bomb(http.StatusInternalServerError, err.Error())
			}
			u := &models.User{
				Id:       userid,
				Username: iamUsername,
				Password: password,
				Nickname: iamNickname,
				Roles:    models.AdminRole,
				CreateBy: "system",
				UpdateBy: "system",
			}
			err = u.Add(rt.Ctx)
			if err != nil {
				ginx.Bomb(http.StatusInternalServerError, err.Error())
			}
			user = u
			ug, err := models.UserGroupGet(rt.Ctx, "id=?", 1)
			if err != nil {
				ginx.Bomb(http.StatusInternalServerError, err.Error())
			}
			err = ug.AddMembers(rt.Ctx, []int64{userid})
			if err != nil {
				ginx.Bomb(http.StatusInternalServerError, err.Error())
			}
		}
		if iamUsername != "" && iamUsername != user.Username {
			// 由于监控服务会初始化一个root用户，其 userid 为 1，所以当应用上云平台的用户 userid 也为 1 时，无法顺利关联用户
			// 所以这里做一个特殊处理，使得监控服务的 root 用户的 username 与 IAM 平台的 root 用户的 username 一致
			user.Username = iamUsername
			err = user.Update(rt.Ctx, "username")
			if err != nil {
				ginx.Bomb(http.StatusInternalServerError, err.Error())
			}
		}
		if iamNickname != "" && iamNickname != user.Nickname {
			user.Nickname = iamNickname
			err = user.Update(rt.Ctx, "nickname")
			if err != nil {
				ginx.Bomb(http.StatusInternalServerError, err.Error())
			}
		}

		c.Set("user", user)
		c.Set("isadmin", user.IsAdmin())
		c.Next()
	}
}

func (rt *Router) userGroupWrite() gin.HandlerFunc {
	return func(c *gin.Context) {
		me := c.MustGet("user").(*models.User)
		ug := UserGroup(rt.Ctx, ginx.UrlParamInt64(c, "id"))

		can, err := me.CanModifyUserGroup(rt.Ctx, ug)
		ginx.Dangerous(err)

		if !can {
			ginx.Bomb(http.StatusForbidden, "forbidden")
		}

		c.Set("user_group", ug)
		c.Next()
	}
}

func (rt *Router) bgro() gin.HandlerFunc {
	return func(c *gin.Context) {
		me := c.MustGet("user").(*models.User)
		bg := BusiGroup(rt.Ctx, ginx.UrlParamInt64(c, "id"))

		can, err := me.CanDoBusiGroup(rt.Ctx, bg)
		ginx.Dangerous(err)

		if !can {
			ginx.Bomb(http.StatusForbidden, "forbidden")
		}

		c.Set("busi_group", bg)
		c.Next()
	}
}

// bgrw 逐步要被干掉，不安全
func (rt *Router) bgrw() gin.HandlerFunc {
	return func(c *gin.Context) {
		me := c.MustGet("user").(*models.User)
		bg := BusiGroup(rt.Ctx, ginx.UrlParamInt64(c, "id"))

		can, err := me.CanDoBusiGroup(rt.Ctx, bg, "rw")
		ginx.Dangerous(err)

		if !can {
			ginx.Bomb(http.StatusForbidden, "forbidden")
		}

		c.Set("busi_group", bg)
		c.Next()
	}
}

// bgrwCheck 要逐渐替换掉bgrw方法，更安全
func (rt *Router) bgrwCheck(c *gin.Context, bgid int64) {
	me := c.MustGet("user").(*models.User)
	bg := BusiGroup(rt.Ctx, bgid)

	can, err := me.CanDoBusiGroup(rt.Ctx, bg, "rw")
	ginx.Dangerous(err)

	if !can {
		ginx.Bomb(http.StatusForbidden, "forbidden")
	}

	c.Set("busi_group", bg)
}

func (rt *Router) bgrwChecks(c *gin.Context, bgids []int64) {
	set := make(map[int64]struct{})

	for i := 0; i < len(bgids); i++ {
		if _, has := set[bgids[i]]; has {
			continue
		}

		rt.bgrwCheck(c, bgids[i])
		set[bgids[i]] = struct{}{}
	}
}

func (rt *Router) bgroCheck(c *gin.Context, bgid int64) {
	me := c.MustGet("user").(*models.User)
	bg := BusiGroup(rt.Ctx, bgid)

	can, err := me.CanDoBusiGroup(rt.Ctx, bg)
	ginx.Dangerous(err)

	if !can {
		ginx.Bomb(http.StatusForbidden, "forbidden")
	}

	c.Set("busi_group", bg)
}

func (rt *Router) perm(operation string) gin.HandlerFunc {
	return func(c *gin.Context) {
		me := c.MustGet("user").(*models.User)

		can, err := me.CheckPerm(rt.Ctx, operation)
		ginx.Dangerous(err)

		if !can {
			ginx.Bomb(http.StatusForbidden, "forbidden")
		}

		c.Next()
	}
}

func (rt *Router) admin() gin.HandlerFunc {
	return func(c *gin.Context) {
		userid := c.MustGet("userid").(int64)

		user, err := models.UserGetById(rt.Ctx, userid)
		if err != nil {
			ginx.Bomb(http.StatusUnauthorized, "unauthorized")
		}

		if user == nil {
			ginx.Bomb(http.StatusUnauthorized, "unauthorized")
		}

		roles := strings.Fields(user.Roles)
		found := false
		for i := 0; i < len(roles); i++ {
			if roles[i] == models.AdminRole {
				found = true
				break
			}
		}

		if !found {
			ginx.Bomb(http.StatusForbidden, "forbidden")
		}

		c.Set("user", user)
		c.Next()
	}
}

func (rt *Router) extractTokenMetadata(r *http.Request) (*AccessDetails, error) {
	token, err := rt.verifyToken(rt.HTTP.JWTAuth.SigningKey, rt.extractToken(r))
	if err != nil {
		return nil, err
	}

	claims, ok := token.Claims.(jwt.MapClaims)
	if ok && token.Valid {
		userID, ok := claims["user_id"].(float64)
		if !ok {
			return nil, fmt.Errorf("failed to parse user_id from jwt")
		}
		username, ok := claims["username"].(string)
		if !ok {
			return nil, fmt.Errorf("failed to parse user_name from jwt")
		}
		exp, ok := claims["exp"].(float64)
		if !ok {
			return nil, fmt.Errorf("failed to parse exp from jwt")
		}
		iamUsername, ok := claims["iam_username"].(string)
		if !ok {
			// 只有应用上云平台的jwt会有该字段，因此如果没有 iam_username，则可以忽略
			fmt.Println("failed to parse iam_username from jwt")
		}
		iamNickname, ok := claims["iam_nickname"].(string)
		if !ok {
			// 只有应用上云平台的jwt会有该字段，因此如果没有 iam_nickname，则可以忽略
			fmt.Println("failed to parse iam_nickname from jwt")
		}
		accessuuid := str.MD5(fmt.Sprintf("%s-%d", username, int64(exp)))
		userIdentity := fmt.Sprintf("%d-%s", int64(userID), username)
		return &AccessDetails{
			AccessUuid:   accessuuid,
			UserIdentity: userIdentity,
			IAMUsername:  iamUsername,
			IAMNickname:  iamNickname,
		}, nil
	}

	return nil, err
}

func (rt *Router) extractToken(r *http.Request) string {
	// Authorization 对应该平台自身的 jwt token，Grauthorization 对应应用上云平台的 jwt token
	// 此处做兼容处理，如果 Grauthorization 存在，则优先使用 Grauthorization
	// 为了确保 JWT 可以被正确解析，需要确保应用上云平台的 JWT Secret 与该平台的 JWT Secret 一致
	tok := r.Header.Get("Authorization")
	grToken := r.Header.Get("Grauthorization")
	if len(grToken) > 6 && strings.ToUpper(grToken[0:6]) == "GRJWT " {
		return grToken[6:]
	}
	if len(tok) > 6 && strings.ToUpper(tok[0:7]) == "BEARER " {
		return tok[7:]
	}

	// 当请求经过 rainbond-console 代理时，Authorization 头可能被去掉或为空
	// 此时从 URL query 参数或 cookie 中提取 token 作为兜底
	queryToken := r.URL.Query().Get("token")
	if queryToken != "" {
		return queryToken
	}
	cookie, err := r.Cookie("token")
	if err == nil && cookie.Value != "" {
		return cookie.Value
	}
	return ""
}

func (rt *Router) createAuth(ctx context.Context, userIdentity string, td *TokenDetails) error {
	at := time.Unix(td.AtExpires, 0)
	rte := time.Unix(td.RtExpires, 0)
	now := time.Now()

	errAccess := rt.Redis.Set(ctx, rt.wrapJwtKey(td.AccessUuid), userIdentity, at.Sub(now)).Err()
	if errAccess != nil {
		return errAccess
	}

	errRefresh := rt.Redis.Set(ctx, rt.wrapJwtKey(td.RefreshUuid), userIdentity, rte.Sub(now)).Err()
	if errRefresh != nil {
		return errRefresh
	}

	return nil
}

func (rt *Router) fetchAuth(ctx context.Context, givenUuid string) (string, error) {
	return rt.Redis.Get(ctx, rt.wrapJwtKey(givenUuid)).Result()
}

func (rt *Router) deleteAuth(ctx context.Context, givenUuid string) error {
	return rt.Redis.Del(ctx, rt.wrapJwtKey(givenUuid)).Err()
}

func (rt *Router) deleteTokens(ctx context.Context, authD *AccessDetails) error {
	// get the refresh uuid
	refreshUuid := authD.AccessUuid + "++" + authD.UserIdentity

	// delete access token
	err := rt.Redis.Del(ctx, rt.wrapJwtKey(authD.AccessUuid)).Err()
	if err != nil {
		return err
	}

	// delete refresh token
	err = rt.Redis.Del(ctx, rt.wrapJwtKey(refreshUuid)).Err()
	if err != nil {
		return err
	}

	return nil
}

func (rt *Router) wrapJwtKey(key string) string {
	return rt.HTTP.JWTAuth.RedisKeyPrefix + key
}

type TokenDetails struct {
	AccessToken  string
	RefreshToken string
	AccessUuid   string
	RefreshUuid  string
	AtExpires    int64
	RtExpires    int64
}

func (rt *Router) createTokens(signingKey, userIdentity string) (*TokenDetails, error) {
	td := &TokenDetails{}
	td.AtExpires = time.Now().Add(time.Minute * time.Duration(rt.HTTP.JWTAuth.AccessExpired)).Unix()
	uid := strings.Split(userIdentity, "-")[0]
	var err error
	userID, err := strconv.ParseFloat(uid, 64)
	if err != nil {
		return nil, err
	}
	username := strings.Split(userIdentity, "-")[1]

	td.AccessUuid = str.MD5(fmt.Sprintf("%s-%d", username, td.AtExpires))

	td.RtExpires = time.Now().Add(time.Minute * time.Duration(rt.HTTP.JWTAuth.RefreshExpired)).Unix()
	td.RefreshUuid = td.AccessUuid + "++" + userIdentity

	// Creating Access Token
	atClaims := jwt.MapClaims{}
	atClaims["authorized"] = true
	atClaims["access_uuid"] = td.AccessUuid
	atClaims["user_identity"] = userIdentity
	atClaims["user_id"] = userID
	atClaims["username"] = username
	atClaims["exp"] = td.AtExpires
	at := jwt.NewWithClaims(jwt.SigningMethodHS256, atClaims)
	td.AccessToken, err = at.SignedString([]byte(signingKey))
	if err != nil {
		return nil, err
	}

	// Creating Refresh Token
	rtClaims := jwt.MapClaims{}
	rtClaims["refresh_uuid"] = td.RefreshUuid
	rtClaims["user_identity"] = userIdentity
	rtClaims["exp"] = td.RtExpires
	jrt := jwt.NewWithClaims(jwt.SigningMethodHS256, rtClaims)
	td.RefreshToken, err = jrt.SignedString([]byte(signingKey))
	if err != nil {
		return nil, err
	}

	return td, nil
}

func (rt *Router) verifyToken(signingKey, tokenString string) (*jwt.Token, error) {
	if tokenString == "" {
		return nil, fmt.Errorf("bearer token not found")
	}

	token, err := jwt.Parse(tokenString, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected jwt signing method: %v", token.Header["alg"])
		}
		return []byte(signingKey), nil
	})
	if err != nil {
		return nil, err
	}
	return token, nil
}
