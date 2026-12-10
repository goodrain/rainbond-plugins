package sender

import (
	"github.com/ccfos/nightingale/v6/alert/astats"
	"github.com/ccfos/nightingale/v6/models"
	"github.com/ccfos/nightingale/v6/pkg/tplx"
	"github.com/prometheus/client_golang/prometheus"
	"html/template"
	"os"
	"testing"
)

// 该文件仅用于本地调试，并未做断言处理
func TestIamEmailSender_Send(t *testing.T) {
	if os.Getenv("N9E_RUN_NOTIFICATION_INTEGRATION_TESTS") != "1" {
		t.Skip("external notification delivery requires explicit integration-test opt-in")
	}
	contacts := []byte(`{"iam_email":"yangk@rainbond.com"}`)
	msgCtx := MessageContext{
		//INSERT INTO `users` (`id`, `username`, `nickname`, `password`, `phone`, `email`, `portrait`, `roles`, `contacts`, `maintainer`, `create_at`, `create_by`, `update_at`, `update_by`) VALUES
		//(12, '2a34f90792de33f782c4a2a8fc1c1f29', '超管', '042c05fffc2f49ca29a76223f3a438e1', '', '', '/image/avatar1.png', 'Admin', '{\"dingtalk_robot_token\":\"asdasd\"}', 0, 1723621413, 'system', 1723772791, '2a34f90792de33f782c4a2a8fc1c1f29');
		Users: []*models.User{
			{
				Id:       12,
				Username: "2a34f90792de33f782c4a2a8fc1c1f29",
				Contacts: contacts,
			},
		},

		Rule: &models.AlertRule{},
		// &{44137 prometheus rbd-monitor 2 2 rainbond ba5f5b28b2d2398931d67fa18c2c0b37 81 CPU占用率过低警告（测试用） 5分钟内, 节点 10.10.10.25:6100 使用的CPU资源低于85%. CPU使用量为 5.80% metric  2 20 sum by(instance) (rate(process_cpu_seconds_total[5m])) * 100 < 85 {"queries":[{"keys":{"labelKey":"","valueKey":""},"prom_ql":"sum by(instance) (rate(process_cpu_seconds_total[5m])) * 100 \u003c 85","severity":2}]} map[queries:[map[keys:map[labelKey: valueKey:] prom_ql:sum by(instance) (rate(process_cpu_seconds_total[5m])) * 100 < 85 severity:2]]] 5  []  1 iam_email [iam_email] 2 [2] [0xc000d95c00]   1724752478 5.80264  instance=10.10.10.25:6100,,rulename=CPU占用率过低警告（测试用） [instance=10.10.10.25:6100 rulename=CPU占用率过低警告（测试用）] map[instance:10.10.10.25:6100 rulename:CPU占用率过低警告（测试用）] {} map[] false [<id:1 username:root nickname: email: phone: contacts:{"feishu_robot_token":"https://open.feishu.cn/open-apis/bot/v2/hook/23af4b87-3b8b-44a6-9eeb-7315ea14b2a2","iam_email":"yangk@rainbond.com"}>] 1724752478 1724752478 42 1724729533 <nil> 0  0 []}
		Events: []*models.AlertCurEvent{
			{
				Id:              44137,
				Cate:            "prometheus",
				Cluster:         "rbd-monitor",
				DatasourceId:    2,
				GroupId:         2,
				GroupName:       "rainbond",
				Hash:            "ba5f5b28b2d2398931d67fa18c2c0b37",
				RuleId:          81,
				RuleName:        "CPU占用率过低警告（测试用）",
				RuleNote:        "5分钟内, 节点 10.10.10.25:6100 使用的CPU资源低于85%.",
				RuleProd:        "CPU使用量为 5.80%",
				RuleAlgo:        "metric",
				Severity:        2,
				PromForDuration: 20,
				PromQl:          "sum by(instance) (rate(process_cpu_seconds_total[5m])) * 100 < 85",
				RuleConfig:      `{"queries":[{"keys":{"labelKey":"","valueKey":""},"prom_ql":"sum by(instance) (rate(process_cpu_seconds_total[5m])) * 100 \u003c 85","severity":2}]}`,
			},
		},
		Stats: &astats.Stats{
			AlertNotifyErrorTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
				Namespace: "n9e",
				Subsystem: "alert",
				Name:      "alert_notify_error_total",
				Help:      "Number of alert notify error.",
			}, []string{"notify_type"}),
			AlertNotifyTotal: prometheus.NewCounterVec(prometheus.CounterOpts{
				Namespace: "n9e",
				Subsystem: "alert",
				Name:      "alert_notify_total",
				Help:      "Number of alert notify.",
			}, []string{"notify_type"}),
		},
	}
	tpl, err := template.New(models.IamEmail).Funcs(tplx.TemplateFuncMap).Parse(models.TplMap[models.IamEmail])
	if err != nil {
		return
	}
	es := &IamEmailSender{
		tpl: tpl,
	}
	es.Send(msgCtx)
}
