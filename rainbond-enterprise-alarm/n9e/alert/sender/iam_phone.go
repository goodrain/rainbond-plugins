// 该包主要用于获取用户联系方式，并且将告警信息通过IAM发送到用户手机上。
package sender

import (
	"fmt"
	"github.com/ccfos/nightingale/v6/models"
	"github.com/toolkits/pkg/logger"
	neturl "net/url"
	"os"
)

type IamPhoneSender struct {
}

type iamPhone struct {
	ID            string            `json:"id"`
	TemplateParam map[string]string `json:"templateParam"`
	Mobile        string            `json:"mobile"`
}

func (es *IamPhoneSender) Send(ctx MessageContext) {
	if len(ctx.Users) == 0 || len(ctx.Events) == 0 {
		return
	}
	// 获取报警信息将要发送的用户，这里是获取用户自己配置的手机联系方式
	phones := es.extract(ctx.Users)
	alarm_name := ctx.Events[0].RuleName
	// 获取 IAM_GW_HOST 环境变量，如果没有设置则使用默认值，需要使用内部网关，否则无法解决授权问题
	// 另外，如果容器部署，hosts 未做公网解析的话，还需要设置 hostalias 字段
	host := "https://iam-inner-gw-mg-abut.9n1m.com"
	if os.Getenv("IAM_GW_HOST") != "" {
		host = os.Getenv("IAM_GW_HOST")
	}
	url, err := neturl.JoinPath(host, "/sms-service/sms/send-by-template")
	if err != nil {
		logger.Errorf("failed to join url: %v", err)
		return
	}
	// 这里的短信模版ID是九牛一毛平台的模版ID
	templateID := "1751182383685685281"
	if os.Getenv("SMS_TEMPLATE_ID") != "" {
		templateID = os.Getenv("SMS_TEMPLATE_ID")
	}
	level_name := ctx.Events[0].Severity
	alarm_note := ctx.Events[0].RuleNote
	body := iamPhone{
		ID: templateID,
		TemplateParam: map[string]string{
			"alarm_name": truncateString(alarm_name, 34),
			"level_name": fmt.Sprintf("%d", level_name),
			"alarm_note": truncateString(alarm_note, 34),
		},
	}
	// ${alarm_name}：${level_name}级告警，告警信息：${alarm_note}，具体请登录平台查看。
	// 由于短信模版发送信息有限，因此只支持如上内容，如上内容发送出去后的短信文本示例如下：
	// CPU占用率过低警告（测试用）：2级告警，告警信息：5分钟内, 节点 10.10.10.25:6100 使用的CPU资源低于85%.，具体请登录平台。
	logger.Debugf("模版报警信息: %v", fmt.Sprintf("%s：%d级告警，告警信息：%s，具体请登录平台查看。", alarm_name, level_name, alarm_note))
	logger.Infof("iam phone sender: send body: %v, send to: %v", body, phones)
	for _, phone := range phones {
		body.Mobile = phone
		doSend(url, body, models.IamPhone, ctx.Stats)
	}
	ctx.Stats.AlertNotifyTotal.WithLabelValues(models.IamPhone).Add(float64(len(phones)))
}

// 从用户信息中提取手机号
func (es *IamPhoneSender) extract(users []*models.User) []string {
	phones := make([]string, 0, len(users))
	for _, user := range users {
		if token, has := user.ExtractToken(models.IamPhone); has {
			phone := token
			phones = append(phones, phone)
		}
	}
	return phones
}

// 添加一个辅助函数来截断字符串
func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}
