# Nightingale Webhook Logger

一个无页面、无数据库的夜莺 Webhook 接收服务。服务解析夜莺告警或恢复事件，把关键字段以单行 JSON 输出到标准输出，适合在 Rainbond 中直接查看组件日志验证告警链路。

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/webhooks/nightingale` | 接收单个事件对象或事件数组 |
| `GET` | `/healthz` | 健康检查 |

成功响应：

```json
{
  "data": {
    "accepted": 1,
    "request_id": "generated-request-id"
  }
}
```

默认日志包含规则、数据源、业务组、级别、LogQL、触发值、标签、附加信息和恢复状态。不会默认输出整个原始请求，避免把通知用户等额外信息写入日志。

## 本地运行

```bash
go run ./cmd/server
```

发送测试事件：

```bash
curl -i \
  -H 'Content-Type: application/json' \
  -d '{
    "cate": "loki",
    "rule_id": 1,
    "rule_name": "loki-webhook-test",
    "severity": 1,
    "trigger_value": "3",
    "tags_map": {"namespace": "rbd-plugins"},
    "is_recovered": false
  }' \
  http://127.0.0.1:8080/api/v1/webhooks/nightingale
```

## Docker

```bash
docker build -t nightingale-webhook-logger .
docker run --rm -p 8080:8080 nightingale-webhook-logger
```

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8080` | HTTP 监听端口 |
| `NIGHTINGALE_WEBHOOK_TOKEN` | 空 | 可选鉴权 Token；为空时不鉴权 |
| `MAX_BODY_BYTES` | `1048576` | 最大请求体字节数 |
| `MAX_EVENTS` | `100` | 单次最多接收的事件数 |
| `LOG_RAW_EVENT` | `false` | 是否额外记录完整原始事件 |

如果设置了 `NIGHTINGALE_WEBHOOK_TOKEN`，夜莺规则中的回调地址配置为：

```text
https://你的访问域名/api/v1/webhooks/nightingale?token=<你的环境变量值>
```

夜莺规则级回调无法自定义请求 Header，因此服务同时支持 URL 查询参数。查询参数可能出现在网关访问日志中，生产使用时应关闭或脱敏网关的查询参数日志，并限制该接口的访问来源。

## Rainbond 配置

1. 将本目录作为源码根目录构建，或构建并推送 Docker 镜像。
2. 组件端口设置为 `8080`，协议选择 HTTP。
3. 创建 HTTP 对外访问策略。
4. 在夜莺告警规则的“回调地址”中填写完整接口地址。
5. 触发告警后，在组件日志中搜索 `nightingale webhook received`。

告警事件的 `is_recovered` 为 `false`，恢复事件为 `true`。如果规则会产生多条时序，每条告警事件都会单独输出一行日志。
