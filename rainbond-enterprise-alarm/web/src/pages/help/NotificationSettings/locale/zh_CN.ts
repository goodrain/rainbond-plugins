const zh_CN = {
  title: '通知高级设置',
  webhooks: {
    help_content:
      '回调机制，用于和其他系统之间的集成。产生告警事件之后，会推送给各个回调地址，您可以自己开发一个 HTTP API 配置到这里，接收告警事件，进而做一些自动化的、定制化的逻辑。回调时使用的 HTTP 方法是 POST，会把告警事件的内容以 JSON 格式放到 HTTP Request Body 中，事件数据结构请参考这里。您可以找一台和网络互通的机器（假设其 IP 是 10.1.2.3），在上面用 nc 起一个端口，比如 `nc -k -l 4321` 即可用 nc 监听在 4321 端口，然后您把 `http://10.1.2.3:4321` 配置到回调地址里，然后去创建个告警规则，一旦触发，就会回调这个地址，您就可以在 nc 命令的输出中看到回调过来的详细数据格式了。',
    title: '全局事件回调',
    enable: '启用',
    note: '备注',
    url: 'URL',
    timeout: '超时 (单位: s)',
    basic_auth_user: '用户名 (Basic Auth)',
    basic_auth_password: '密码 (Basic Auth)',
    skip_verify: '跳过 SSL 验证',
    add: '添加',
    help: `
      如果您想把告警事件全部转发到另一个平台处理，可以通过这里的全局回调地址来实现。
      <br />
      <br />
      通常来讲，监控系统专注在数据采集、存储、分析、告警事件生成，对于事件的后续分发、降噪、认领、升级、排班、协同，通常由单独的产品来解决，这类产品统一称为事件 OnCall 类产品，OnCall 产品被广泛应用在践行 SRE 理念的公司。
      <br />
      <br />
      OnCall 产品通常可以对接各类监控系统，比如 Prometheus、Nightingale、Zabbix、ElastAlert、蓝鲸、各类云监控，各个监控系统通过 WebHook 的方式把告警事件推给 OnCall 中心，用户在 OnCall 中心完成后续的分发、降噪、处理。
    `,
  },
  script: {
    title: '通知脚本',
    enable: '启用',
    timeout: '超时 (单位: s)',
    type: ['使用脚本', '使用路径'],
    path: '文件路径',
    content: '脚本内容',
  },
  channels: {
    title: '通知渠道',
    name: '名称',
    ident: '标识',
    ident_msg1: '标识只能包含字母、数字、下划线和中划线',
    ident_msg2: '标识已存在',
    hide: '隐藏',
    add: '添加',
    add_title: '添加通知媒介',
    edit_title: '编辑通知媒介',
    enabled: '启用',
  },
  contacts: {
    title: '联系方式字段定义',
    add_title: '添加联系方式字段',
    edit_title: '编辑联系方式字段',
  },
  smtp: {
    title: 'SMTP 设置',
    testMessage: '已发送测试邮件，请查收',
  },
  ibex: {
    title: '自愈配置',
  },
};
export default zh_CN;
