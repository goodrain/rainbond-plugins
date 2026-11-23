// 该包主要用于获取用户邮箱，并且将告警信息通过IAM发送到用户邮箱
package sender

import (
	"github.com/ccfos/nightingale/v6/models"
	"github.com/toolkits/pkg/logger"
	"html/template"
	neturl "net/url"
	"os"
)

type IamEmailSender struct {
	tpl *template.Template
}

type iamEmail struct {
	Subject string   `json:"subject"`
	Content string   `json:"content"`
	To      []string `json:"to"`
}

func (es *IamEmailSender) Send(ctx MessageContext) {
	if len(ctx.Users) == 0 || len(ctx.Events) == 0 {
		return
	}
	// 获取报警信息将要发送的用户，这里是获取用户自己配置的邮箱联系方式
	tos := es.extract(ctx.Users)

	subject := ctx.Events[0].RuleName
	// 这里是将 events 信息渲染到模板中，生成告警内容
	content := BuildTplMessage(models.IamEmail, es.tpl, ctx.Events)
	logger.Infof("events: %v", ctx.Events[0])
	// 获取 IAM_GW_HOST 环境变量，如果没有设置则使用默认值，需要使用内部网关，否则无法解决授权问题
	// 另外，如果容器部署，hosts 未做公网解析的话，还需要设置 hostalias 字段
	host := "https://iam-inner-gw-mg-abut.9n1m.com"
	if os.Getenv("IAM_GW_HOST") != "" {
		host = os.Getenv("IAM_GW_HOST")
	}
	url, err := neturl.JoinPath(host, "/sms-service/email/send")
	if err != nil {
		logger.Errorf("failed to join url: %v", err)
		return
	}
	body := iamEmail{
		Subject: subject,
		Content: content,
		To:      tos,
	}
	logger.Infof("iam email send to: %v", tos)
	doSend(url, body, models.IamEmail, ctx.Stats)
	ctx.Stats.AlertNotifyTotal.WithLabelValues(models.IamEmail).Add(float64(len(tos)))
}

// 从用户信息中提取邮箱
func (es *IamEmailSender) extract(users []*models.User) []string {
	emails := make([]string, 0, len(users))
	for _, user := range users {
		if token, has := user.ExtractToken(models.IamEmail); has {
			email := token
			emails = append(emails, email)
		}
	}
	return emails
}
