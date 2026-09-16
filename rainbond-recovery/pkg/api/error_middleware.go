package api

import (
	"fmt"
	"net/http"
	"runtime/debug"

	"github.com/gin-gonic/gin"
	"github.com/sirupsen/logrus"
)

// ErrorResponse 统一错误响应格式
type ErrorResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Error   string `json:"error,omitempty"`   // 详细错误信息
	Stack   string `json:"stack,omitempty"`   // 堆栈信息（仅开发环境）
}

// ErrorHandlerMiddleware 统一错误处理中间件
// 功能：
// 1. 捕获所有 panic 并返回 500 错误
// 2. 检查并处理通过 c.Error() 添加的错误
// 3. 记录详细的错误日志
// 4. 返回统一格式的错误响应
func ErrorHandlerMiddleware(showStack bool) gin.HandlerFunc {
	return func(c *gin.Context) {
		defer func() {
			if err := recover(); err != nil {
				// 捕获 panic 并转换为错误响应
				stack := string(debug.Stack())

				// 记录详细日志
				logrus.WithFields(logrus.Fields{
					"error":  err,
					"method": c.Request.Method,
					"path":   c.Request.URL.Path,
					"ip":     c.ClientIP(),
				}).Errorf("Panic recovered: %v\n%s", err, stack)

				// 构建错误响应
				errorResp := ErrorResponse{
					Code:    500,
					Message: "Internal server error",
					Error:   fmt.Sprintf("%v", err),
				}

				// 开发环境下返回堆栈信息
				if showStack {
					errorResp.Stack = stack
				}

				// 如果已经写入响应，则不再写入
				if !c.Writer.Written() {
					c.JSON(http.StatusInternalServerError, errorResp)
				}

				c.Abort()
			}
		}()

		// 执行请求处理
		c.Next()

		// 检查是否有错误被添加到上下文中（通过 c.Error()）
		if len(c.Errors) > 0 {
			// 获取最后一个错误
			lastError := c.Errors.Last()

			// 记录错误日志
			logrus.WithFields(logrus.Fields{
				"error":  lastError.Err,
				"type":   lastError.Type,
				"method": c.Request.Method,
				"path":   c.Request.URL.Path,
				"ip":     c.ClientIP(),
			}).Error("Request error")

			// 如果响应还没有被写入，返回错误响应
			if !c.Writer.Written() {
				statusCode := c.Writer.Status()
				if statusCode == 200 || statusCode == 0 {
					// 如果状态码还是 200 或未设置，改为 500
					statusCode = http.StatusInternalServerError
				}

				errorResp := ErrorResponse{
					Code:    statusCode,
					Message: "Request failed",
					Error:   lastError.Error(),
				}

				c.JSON(statusCode, errorResp)
			}
		}

		// 检查非 2xx 状态码但没有返回响应体的情况
		statusCode := c.Writer.Status()
		if statusCode >= 400 && !c.Writer.Written() {
			errorResp := ErrorResponse{
				Code:    statusCode,
				Message: http.StatusText(statusCode),
			}
			c.JSON(statusCode, errorResp)
		}
	}
}

// HandleError 辅助函数：在 handler 中处理错误
// 用法：
//   if err != nil {
//       api.HandleError(c, http.StatusInternalServerError, "操作失败", err)
//       return
//   }
func HandleError(c *gin.Context, statusCode int, message string, err error) {
	logrus.WithFields(logrus.Fields{
		"error":  err,
		"method": c.Request.Method,
		"path":   c.Request.URL.Path,
		"ip":     c.ClientIP(),
	}).Errorf("%s: %v", message, err)

	c.JSON(statusCode, ErrorResponse{
		Code:    statusCode,
		Message: message,
		Error:   err.Error(),
	})
}

// HandleErrorWithoutDetail 辅助函数：返回错误但不暴露详细信息
// 用于敏感错误（如数据库连接失败、密钥错误等）
func HandleErrorWithoutDetail(c *gin.Context, statusCode int, message string, err error) {
	// 记录详细日志（包含真实错误）
	logrus.WithFields(logrus.Fields{
		"error":  err,
		"method": c.Request.Method,
		"path":   c.Request.URL.Path,
		"ip":     c.ClientIP(),
	}).Errorf("%s: %v", message, err)

	// 返回给客户端的响应（不包含详细错误）
	c.JSON(statusCode, ErrorResponse{
		Code:    statusCode,
		Message: message,
	})
}

// WrapError 辅助函数：包装错误并添加上下文信息
func WrapError(err error, context string) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("%s: %w", context, err)
}
