const zh_CN = {
  user: {
    title: '通知成员',
    search_placeholder: '用户名、邮箱或手机',
    create: '创建引擎账号',
    edit: '编辑成员资料',
  },
  team: {
    title: '接收组管理',
    list: '接收组列表',
    search_placeholder: '用户名、显示名、邮箱或手机',
    create: '创建接收组',
    edit: '编辑接收组',
    add_member: '添加成员',
    empty: '没有与您相关的接收组，请先',
    name: '接收组名称',
    add_member_selected: '已选择 {{num}} 项',
  },
  business: {
    title: '业务组管理',
    list: '业务组',
    search_placeholder: '业务名',
    team_search_placeholder: '搜索接收组名称',
    create: '创建业务组',
    edit: '编辑业务组',
    add_team: '添加团队',
    perm_flag: '权限',
    note_content: '告警规则，告警事件，监控对象，自愈脚本等都归属业务组，是一个在系统里可以自闭环的组织',
    empty: '业务组（监控对象、监控仪表盘、告警规则、自愈脚本都要归属某个业务组）为空，请先',
    name: '业务组名称',
    name_tip: `
      通过 {{separator}} 分隔后会渲染成树结构 <1 />
      如：redis{{separator}}监控 和 redis{{separator}}登录 将显示成如下  <1 />
      redis <1 />
      - 监控 <1 />
      - 登录 <1 />
    `,
    label_enable: '作为标签使用',
    label_enable_tip: '系统会自动把业务组的英文标识作为标签附到该业务组下辖监控对象的时序数据上',
    label_value: '英文标识',
    label_value_tip: `
      <0>
        尽量用英文，不能与其他业务组标识重复，系统会自动生成
        <1>busigroup={{val}}</1>
        的标签
      </0>
    `,
    team_name: '授权组',
    perm_flag_0: '只读',
    perm_flag_1: '读写',
    user_group_msg: '请选择业务组授权组',
  },
  disbale: '禁用',
  enable: '启用',
  ok_and_search: '确定并搜索',
};
export default zh_CN;
