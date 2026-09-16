package handler

import (
	"net/http"

	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/labstack/echo/v4"
	"github.com/sirupsen/logrus"
)

// GetGrayReleases 查询灰度发布列表
// GET /api/v1/gray-releases
// 查询所有灰度发布记录，支持按状态筛选
func GetGrayReleases(c echo.Context) error {
	// 获取查询参数
	status := c.QueryParam("status")

	// 记录请求日志
	logrus.Infof("=== GetGrayReleases Handler Start ===")
	logrus.Infof("Request URI: %s", c.Request().RequestURI)
	logrus.Infof("Query param - status: '%s'", status)
	logrus.Infof("Client IP: %s", c.RealIP())

	// 调用 Rainbond 服务获取数据
	logrus.Infof("Calling RainbondService.GetGrayReleases...")
	response, err := GlobalHandler.RainbondService.GetGrayReleases(c.Request().Context(), status)
	if err != nil {
		logrus.Errorf("Failed to get gray releases from Rainbond: %v", err)
		return utils.ErrorResponse(c, http.StatusInternalServerError, err.Error())
	}

	// 记录响应数据
	logrus.Infof("Rainbond response code: %d", response.Code)
	logrus.Infof("Rainbond response msg: %s", response.Msg)
	logrus.Infof("Gray releases count: %d", len(response.Data.List))
	logrus.Infof("=== GetGrayReleases Handler End ===")

	return utils.SuccessResponse(c, response.Data.List)
}
