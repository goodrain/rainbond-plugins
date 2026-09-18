package middleware

import (
	"time"

	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/labstack/echo/v4"
	"github.com/sirupsen/logrus"
)

// LoggerMiddleware logs HTTP requests
func LoggerMiddleware() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			start := time.Now()

			err := next(c)

			req := c.Request()
			res := c.Response()

			fields := logrus.Fields{
				"method":     req.Method,
				"uri":        req.RequestURI,
				"status":     res.Status,
				"latency_ms": time.Since(start).Milliseconds(),
				"ip":         c.RealIP(),
			}

			if err != nil {
				fields["error"] = err.Error()
				utils.Logger.WithFields(fields).Error("Request failed")
			} else {
				utils.Logger.WithFields(fields).Info("Request completed")
			}

			return err
		}
	}
}
