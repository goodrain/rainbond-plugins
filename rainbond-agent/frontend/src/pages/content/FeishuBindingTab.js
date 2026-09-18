import React, { Component } from 'react'
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Skeleton,
  Space,
  Steps,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  notification
} from 'antd'
import {
  CopyOutlined,
  DisconnectOutlined,
  ExperimentOutlined,
  ExportOutlined,
  KeyOutlined,
  QuestionCircleOutlined,
  SaveOutlined,
  SettingOutlined,
  UserAddOutlined
} from '@ant-design/icons'
import intl from 'react-intl-universal'
import {
  createFeishuBindingCode,
  deleteFeishuGroup,
  deleteFeishuBinding,
  queryFeishuBindings,
  queryFeishuConfig,
  queryFeishuEligibleUsers,
  queryFeishuGroups,
  queryFeishuStatus,
  testFeishuConfig,
  updateFeishuConfig,
  updateFeishuGroup
} from '../../api'
import styles from './FeishuBindingTab.less'

const FEISHU_GUIDE_LINKS = {
  applications: 'https://open.feishu.cn/app',
  bot: 'https://open.feishu.cn/document/faq/bot?lang=zh-CN',
  agent:
    'https://open.feishu.cn/document/mcp_open_tools/integrating-agents-with-feishu/overview',
  longConnection:
    'https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case'
}

const guideLink = (href, label) => (
  <Typography.Link href={href} target="_blank" rel="noreferrer">
    {label} <ExportOutlined />
  </Typography.Link>
)

const getText = (key, fallback, variables) =>
  intl.get(`feishu.${key}`, variables).d(fallback)

const ELIGIBLE_USER_PAGE_SIZE = 100
const MAX_ELIGIBLE_USER_PAGES = 200

const getResponseData = (response) => {
  const body = response && response.data
  if (body && body.data !== undefined) {
    return body.data
  }
  return body || {}
}

const getEligibleUserPage = (response) => {
  const body = (response && response.data) || {}
  const nestedPayloads = [body.data, body.bean, body]
  const payload =
    nestedPayloads.find(
      (item) =>
        item &&
        typeof item === 'object' &&
        (Array.isArray(item.list) || Array.isArray(item.items))
    ) || body
  const readPageValue = (key) =>
    payload[key] !== undefined ? payload[key] : body[key]
  const toPositiveNumber = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : null
  }
  const totalValue = Number(readPageValue('total'))
  return {
    items: Array.isArray(payload.list)
      ? payload.list
      : Array.isArray(payload.items)
        ? payload.items
        : [],
    page: toPositiveNumber(readPageValue('page')),
    pageSize: toPositiveNumber(readPageValue('page_size')),
    total:
      Number.isFinite(totalValue) && totalValue >= 0 ? totalValue : null,
    hasNext:
      typeof readPageValue('has_next') === 'boolean'
        ? readPageValue('has_next')
        : null
  }
}

const formatTime = (value) => {
  if (!value) {
    return '-'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '-'
  }
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date)
}

const getConnectionMeta = (connection, configured) => {
  if (!configured || !connection || !connection.state) {
    return { color: 'default', label: getText('unavailable', '不可用') }
  }
  const state = String(connection.state).toLowerCase()
  if (state === 'connected') {
    return { color: 'success', label: getText('connected', '已连接') }
  }
  if (['starting', 'connecting', 'reconnecting'].includes(state)) {
    return { color: 'processing', label: getText('connecting', '连接中') }
  }
  if (state === 'failed') {
    return { color: 'error', label: getText('failed', '连接失败') }
  }
  return { color: 'warning', label: getText('disconnected', '未连接') }
}

export default class FeishuBindingTab extends Component {
  configFormRef = React.createRef()

  eligibleUsersRequestId = 0

  state = {
    config: null,
    status: null,
    bindings: [],
    primaryAccount: null,
    loading: true,
    loadError: false,
    generatingTarget: '',
    bindingCode: null,
    bindingTarget: null,
    secondsRemaining: 0,
    codeExpired: false,
    disconnectingId: '',
    savingConfig: false,
    testingConfig: false,
    testModalVisible: false,
    testResult: null,
    guideVisible: false,
    usageGuideVisible: false,
    employees: [],
    selectedEmployeeId: '',
    groups: [],
    groupModalVisible: false,
    editingGroup: null,
    groupMemberIds: [],
    savingGroup: false,
    deletingGroupId: ''
  }

  componentDidMount() {
    this.loadIntegration()
  }

  componentWillUnmount() {
    this.unmounted = true
    this.eligibleUsersRequestId += 1
    this.clearCountdown()
  }

  clearCountdown = () => {
    if (this.countdownTimer) {
      window.clearInterval(this.countdownTimer)
      this.countdownTimer = null
    }
  }

  clearBindingCode = (expired = false) => {
    this.clearCountdown()
    if (!this.unmounted) {
        this.setState({
          bindingCode: null,
          bindingTarget: null,
          secondsRemaining: 0,
        codeExpired: expired
      })
    }
  }

  updateCountdown = () => {
    const { bindingCode } = this.state
    if (!bindingCode) {
      this.clearCountdown()
      return
    }
    const secondsRemaining = Math.max(
      0,
      Math.ceil(
        (new Date(bindingCode.expires_at).getTime() - Date.now()) / 1000
      )
    )
    if (secondsRemaining <= 0) {
      this.clearBindingCode(true)
      return
    }
    this.setState({ secondsRemaining })
  }

  startCountdown = () => {
    this.clearCountdown()
    this.updateCountdown()
    if (this.state.bindingCode) {
      this.countdownTimer = window.setInterval(this.updateCountdown, 1000)
    }
  }

  loadIntegration = () => {
    this.setState({ loading: true, loadError: false })
    return Promise.all([
      queryFeishuConfig(),
      queryFeishuStatus(),
      queryFeishuBindings()
    ])
      .then(([
        configResponse,
        statusResponse,
        bindingsResponse
      ]) => {
        if (this.unmounted) {
          return
        }
        const config = getResponseData(configResponse)
        const status = getResponseData(statusResponse)
        const bindingPayload = getResponseData(bindingsResponse)
        const bindings = Array.isArray(bindingPayload.items)
          ? bindingPayload.items
          : []
        const primaryAccount =
          bindingPayload.primary_account &&
          typeof bindingPayload.primary_account === 'object'
            ? bindingPayload.primary_account
            : null
        this.setState({
          config,
          status,
          bindings,
          primaryAccount,
          loading: false
        })
        if (this.configFormRef.current) {
          this.configFormRef.current.setFieldsValue({
            enabled: !!config.enabled,
            app_id: config.app_id || '',
            app_secret: '',
            identity_snapshot_ttl_days:
              config.identity_snapshot_ttl_days || 1
          })
        }
        this.loadGroupManagement()
      })
      .catch(() => {
        if (!this.unmounted) {
          this.setState({ loading: false, loadError: true })
        }
      })
  }

  loadEligibleUsers = () => {
    const requestId = ++this.eligibleUsersRequestId
    const isCurrentRequest = () =>
      !this.unmounted && requestId === this.eligibleUsersRequestId
    const enterpriseId = this.props.enterpriseId
    if (!enterpriseId) return Promise.resolve()
    const employeesById = new Map()
    const loadPage = (page) => {
      if (!isCurrentRequest()) return Promise.resolve(null)
      return queryFeishuEligibleUsers(enterpriseId, {
        page,
        page_size: ELIGIBLE_USER_PAGE_SIZE
      })
        .then((response) => {
          if (!isCurrentRequest()) return null
          const pageResult = getEligibleUserPage(response)
          pageResult.items.forEach((employee) => {
            if (employee && employee.user_id !== undefined) {
              employeesById.set(String(employee.user_id), employee)
            }
          })
          const responsePage = pageResult.page || page
          const responsePageSize =
            pageResult.pageSize || ELIGIBLE_USER_PAGE_SIZE
          const hasMore =
            pageResult.hasNext !== null
              ? pageResult.hasNext
              : pageResult.total !== null
                ? responsePage * responsePageSize < pageResult.total
                : pageResult.items.length >= responsePageSize
          if (
            hasMore &&
            page < MAX_ELIGIBLE_USER_PAGES &&
            isCurrentRequest()
          ) {
            return loadPage(page + 1)
          }
          if (hasMore && isCurrentRequest()) {
            notification.warning({
              message: getText(
                'eligibleUsersLimitReached',
                '成员数量过多，仅加载了前 20000 个账号。'
              )
            })
          }
          return Array.from(employeesById.values())
        })
    }
    return loadPage(1)
      .then((employees) => {
        if (employees && isCurrentRequest()) this.setState({ employees })
      })
      .catch(() => {
        if (isCurrentRequest()) {
          notification.warning({
            message: getText(
              'eligibleUsersLoadError',
              '企业成员信息加载失败。'
            )
          })
        }
      })
  }

  loadGroups = () =>
    queryFeishuGroups()
      .then((groupResponse) => {
        if (this.unmounted) return
        const groupPayload = getResponseData(groupResponse)
        this.setState({
          groups: Array.isArray(groupPayload.items) ? groupPayload.items : []
        })
      })
      .catch(() => {
        if (!this.unmounted) {
          notification.warning({
            message: getText('groupsLoadError', '群授权信息加载失败。')
          })
        }
      })

  loadGroupManagement = () => {
    return Promise.all([this.loadEligibleUsers(), this.loadGroups()])
  }

  saveConfig = (values, resetBindings) => {
    const { config } = this.state
    this.setState({ savingConfig: true })
    return updateFeishuConfig({
      enabled: !!values.enabled,
      app_id: values.app_id.trim(),
      app_secret: values.app_secret || '',
      identity_snapshot_ttl_days: values.identity_snapshot_ttl_days || 1,
      expected_revision: (config && config.config_revision) || 0,
      reset_bindings: !!resetBindings
    })
      .then(() => {
        if (this.unmounted) return
        notification.success({ message: '飞书应用配置已保存' })
        this.setState({ savingConfig: false })
        return this.loadIntegration()
      })
      .catch((error) => {
        if (!this.unmounted) {
          this.setState({ savingConfig: false })
          notification.error({
            message: '保存飞书应用配置失败',
            description: error.message
          })
        }
        throw error
      })
  }

  handleSaveConfig = () => {
    if (!this.configFormRef.current) return
    this.configFormRef.current.validateFields().then((values) => {
      const { config } = this.state
      const changesApp =
        config && config.app_id && config.app_id !== values.app_id.trim()
      if (changesApp) {
        Modal.confirm({
          title: '确认更换飞书 App ID？',
          content: '更换后，原应用绑定将失效，管理员需要使用新应用重新绑定。',
          okText: '更换并使绑定失效',
          okType: 'danger',
          cancelText: '取消',
          onOk: () => this.saveConfig(values, true)
        })
        return
      }
      this.saveConfig(values, false).catch(() => {})
    })
  }

  handleTestConfig = () => {
    if (!this.configFormRef.current) return
    this.configFormRef.current
      .validateFields(['app_id'])
      .then((values) => {
        const allValues = this.configFormRef.current.getFieldsValue()
        this.setState({
          testingConfig: true,
          testModalVisible: true,
          testResult: null
        })
        return testFeishuConfig({
          app_id: values.app_id.trim(),
          app_secret: allValues.app_secret || ''
        })
      })
      .then(() => {
        if (!this.unmounted) {
          this.setState({
            testingConfig: false,
            testResult: {
              type: 'success',
              message: '飞书应用凭据验证通过'
            }
          })
        }
      })
      .catch((error) => {
        if (!this.unmounted) {
          this.setState({ testingConfig: false })
          if (error && error.errorFields) return
          this.setState({
            testResult: {
              type: 'error',
              message: '飞书应用凭据验证失败'
            }
          })
        }
      })
  }

  generateBindingCode = (payload, bindingTarget) => {
    const { generatingTarget, status } = this.state
    if (
      generatingTarget ||
      !status ||
      !status.enabled ||
      !status.configured
    ) {
      return
    }
    this.clearBindingCode()
    this.setState({
      generatingTarget: bindingTarget.type,
      codeExpired: false
    })
    createFeishuBindingCode(payload)
      .then((response) => {
        if (this.unmounted) {
          return
        }
        const bindingCode = getResponseData(response)
        const expiresAt = new Date(bindingCode.expires_at).getTime()
        if (
          !bindingCode.code ||
          !Number.isFinite(expiresAt) ||
          expiresAt <= Date.now()
        ) {
          throw new Error('Invalid binding code response')
        }
        this.setState(
          {
            generatingTarget: '',
            bindingCode,
            bindingTarget,
            codeExpired: false
          },
          this.startCountdown
        )
      })
      .catch(() => {
        if (!this.unmounted) {
          this.setState({ generatingTarget: '' })
          notification.error({
            message: getText('generateError', '绑定码生成失败，请稍后重试。')
          })
        }
      })
  }

  handleGeneratePrimaryCode = () => {
    const { primaryAccount } = this.state
    this.generateBindingCode({}, {
      type: 'primary',
      typeLabel: getText('primaryAccount', '主账号'),
      username:
        (primaryAccount && primaryAccount.username) ||
        getText('currentEnterpriseAdmin', '当前企业管理员')
    })
  }

  handleGenerateMemberCode = () => {
    const { employees, selectedEmployeeId } = this.state
    if (!selectedEmployeeId) {
      notification.warning({
        message: getText(
          'memberSelectionRequired',
          '请先选择需要邀请的成员'
        )
      })
      return
    }
    const employee = employees.find(
      (item) => String(item.user_id) === String(selectedEmployeeId)
    )
    this.generateBindingCode(
      { user_id: selectedEmployeeId },
      {
        type: 'member',
        typeLabel: getText('memberAccount', '成员账号'),
        username:
          (employee && (employee.display_name || employee.username)) ||
          selectedEmployeeId
      }
    )
  }

  openGroupModal = (group) => {
    const primaryUserId = this.state.primaryAccount && this.state.primaryAccount.user_id
    this.setState({
      groupModalVisible: true,
      editingGroup: group,
      groupMemberIds: (group.members || [])
        .map((member) => member.userId || member.user_id)
        .filter(
          (userId) =>
            userId !== undefined &&
            (!primaryUserId || String(userId) !== String(primaryUserId))
        )
        .map(String)
    })
  }

  closeGroupModal = () => {
    this.setState({
      groupModalVisible: false,
      editingGroup: null,
      groupMemberIds: []
    })
  }

  saveGroup = (status = 'active') => {
    const { editingGroup, groupMemberIds } = this.state
    if (!editingGroup) return
    if (status === 'active' && !groupMemberIds.length) {
      notification.warning({
        message: getText(
          'groupMemberRequired',
          '请至少选择一名可使用群聊的成员。'
        )
      })
      return
    }
    this.setState({ savingGroup: true })
    updateFeishuGroup(editingGroup.policyId || editingGroup.policy_id, {
      status,
      member_user_ids: groupMemberIds
    }).then(() => {
      if (this.unmounted) return
      notification.success({
        message:
          status === 'active'
            ? getText('groupEnabledSuccess', '群授权已启用')
            : getText('groupStatusUpdated', '群授权状态已更新')
      })
      this.setState(
        {
          savingGroup: false,
          groupModalVisible: false,
          editingGroup: null,
          groupMemberIds: []
        },
        this.loadGroups
      )
    }).catch(() => {
      if (!this.unmounted) {
        this.setState({ savingGroup: false })
        notification.error({
          message: getText('groupSaveError', '保存群授权失败')
        })
      }
    })
  }

  confirmRemoveGroup = () => {
    const { editingGroup } = this.state
    if (!editingGroup) return
    const policyId = editingGroup.policyId || editingGroup.policy_id
    Modal.confirm({
      title: getText('groupRemoveTitle', '确认解除当前群聊？'),
      content: getText(
        'groupRemoveContent',
        '解除后，该群将不能继续使用 AI 助手，也不会再接收定时任务通知。需要更换群聊时，请解除后在新群重新登记。'
      ),
      okText: getText('groupRemove', '解除群聊'),
      okButtonProps: { danger: true },
      cancelText: getText('cancel', '取消'),
      onOk: () => {
        this.setState({ deletingGroupId: policyId })
        return deleteFeishuGroup(policyId)
          .then(() => {
            if (this.unmounted) return
            notification.success({
              message: getText('groupRemovedSuccess', '群聊已解除')
            })
            this.setState({
              deletingGroupId: '',
              groupModalVisible: false,
              editingGroup: null,
              groupMemberIds: []
            })
            return this.loadGroups()
          })
          .catch(() => {
            if (!this.unmounted) {
              this.setState({ deletingGroupId: '' })
              notification.error({
                message: getText('groupRemoveError', '解除群聊失败')
              })
            }
            return Promise.reject(new Error('group_remove_failed'))
          })
      }
    })
  }

  getGroupStatusMeta = (status) => {
    const statusMap = {
      active: {
        color: 'success',
        label: getText('groupStatusActive', '已启用')
      },
      pending: {
        color: 'processing',
        label: getText('groupStatusPending', '待配置')
      },
      disabled: {
        color: 'warning',
        label: getText('groupStatusDisabled', '已暂停')
      },
      revoked: {
        color: 'default',
        label: getText('groupStatusRevoked', '已撤销')
      }
    }
    return statusMap[status] || {
      color: 'default',
      label: status || getText('groupStatusUnknown', '未知')
    }
  }

  getGroupLabel = (group) => {
    const chatId = String(group.chatId || group.chat_id || '')
    return (
      group.displayName ||
      group.display_name ||
      getText('groupFallbackName', `群聊 ${chatId.slice(-8) || '-'}`, {
        suffix: chatId.slice(-8) || '-'
      })
    )
  }

  isActiveBinding = (userId) => {
    const now = Date.now()
    return this.state.bindings.some((binding) => {
      const expiresAt = Date.parse(binding.snapshot_expires_at)
      return (
        String(binding.user_id) === String(userId) &&
        binding.status === 'active' &&
        Number.isFinite(expiresAt) &&
        expiresAt > now
      )
    })
  }

  renderGroupManagement = () => {
    const {
      groups,
      employees,
      primaryAccount,
      editingGroup,
      groupMemberIds,
      groupModalVisible,
      savingGroup,
      deletingGroupId
    } = this.state
    const currentGroup = groups.find((group) => group.status !== 'revoked')
    const primaryUserId = primaryAccount && primaryAccount.user_id
    const memberEmployees = employees.filter(
      (employee) =>
        !primaryUserId || String(employee.user_id) !== String(primaryUserId)
    )
    const groupColumns = [
      {
        title: getText('groupColumnName', '群聊'),
        key: 'group',
        width: 230,
        render: (_, group) => {
          const chatId = String(group.chatId || group.chat_id || '')
          return (
            <Space direction="vertical" size={0}>
              <Typography.Text strong>{this.getGroupLabel(group)}</Typography.Text>
              <Typography.Text type="secondary" className={styles.maskedId}>
                {chatId ? `...${chatId.slice(-8)}` : '-'}
              </Typography.Text>
            </Space>
          )
        }
      },
      {
        title: getText('status', '状态'),
        dataIndex: 'status',
        key: 'status',
        width: 105,
        render: (status) => {
          const meta = this.getGroupStatusMeta(status)
          return <Tag color={meta.color}>{meta.label}</Tag>
        }
      },
      {
        title: getText('groupColumnCapability', '授权能力'),
        key: 'capability',
        width: 180,
        render: () => (
          <Typography.Text>
            {getText('groupAdminCapability', '企业管理员等效能力')}
          </Typography.Text>
        )
      },
      {
        title: getText('groupColumnMembers', '授权成员'),
        key: 'members',
        width: 190,
        render: (_, group) => {
          const configurableMembers = (group.members || []).filter((member) => {
            const userId = member.userId || member.user_id
            return !primaryUserId || String(userId) !== String(primaryUserId)
          })
          const activeCount = configurableMembers.filter(
            (member) => member.status === 'active'
          ).length
          const pendingCount = configurableMembers.filter(
            (member) => member.status === 'pending_binding'
          ).length
          return (
            <Space size={6} wrap>
              <Tag color="success">
                {getText('groupActiveMembers', `${activeCount} 已生效`, {
                  count: activeCount
                })}
              </Tag>
              {pendingCount > 0 && (
                <Tag color="warning">
                  {getText('groupPendingMembers', `${pendingCount} 待绑定`, {
                    count: pendingCount
                  })}
                </Tag>
              )}
            </Space>
          )
        }
      },
      {
        title: getText('groupColumnTime', '更新时间 / 到期时间'),
        key: 'time',
        width: 220,
        render: (_, group) => (
          <Space direction="vertical" size={0}>
            <span>{formatTime(group.updatedAt || group.updated_at)}</span>
            <Typography.Text type="secondary">
              {getText('groupExpiryLabel', '到期：{time}', {
                time: formatTime(group.expiresAt || group.expires_at)
              })}
            </Typography.Text>
          </Space>
        )
      },
      {
        title: getText('action', '操作'),
        key: 'action',
        width: 120,
        fixed: 'right',
        render: (_, group) => (
          <Button
            icon={<SettingOutlined />}
            onClick={() => this.openGroupModal(group)}
          >
            {getText('groupManage', '管理授权')}
          </Button>
        )
      }
    ]
    const selectedActiveCount = groupMemberIds.filter((userId) =>
      this.isActiveBinding(userId)
    ).length
    const selectedPendingCount = groupMemberIds.length - selectedActiveCount
    const editingStatus = editingGroup
      ? this.getGroupStatusMeta(editingGroup.status)
      : null
    const editingChatId = editingGroup
      ? String(editingGroup.chatId || editingGroup.chat_id || '')
      : ''
    return (
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <div>
            <h3>{getText('groupTitle', '群聊授权')}</h3>
            <p>
              {getText(
                'groupDescription',
                '主账号在群内 @机器人发送 /enable-group 完成登记后，在此配置可使用该群的成员。'
              )}
            </p>
          </div>
        </div>
        <Alert
          className={styles.groupLimitNotice}
          showIcon
          type="info"
          message={getText(
            'groupSingleLimit',
            '每个企业只能对接一个飞书群聊'
          )}
          description={getText(
            'groupSingleLimitDescription',
            '暂停不会释放名额，解除后才能更换。定时任务只向当前唯一有效群聊发送通知。'
          )}
        />
        {!currentGroup ? (
          <Empty
            className={styles.groupEmpty}
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={getText(
              'groupEmpty',
              '暂无已登记群聊，请先在飞书群内完成登记。'
            )}
          />
        ) : (
          <Table
            className={styles.groupTable}
            columns={groupColumns}
            dataSource={[currentGroup]}
            rowKey={(group) => group.policyId || group.policy_id}
            pagination={false}
            size="middle"
            scroll={{ x: 1045 }}
          />
        )}
        <Modal
          title={getText('groupModalTitle', '配置群聊授权')}
          open={groupModalVisible}
          width={720}
          confirmLoading={savingGroup}
          okText={getText('groupEnable', '启用授权')}
          okButtonProps={{ disabled: !groupMemberIds.length }}
          onOk={() => this.saveGroup('active')}
          onCancel={this.closeGroupModal}
          footer={[
            editingGroup ? (
              <Button
                key="remove"
                danger
                icon={<DisconnectOutlined />}
                loading={deletingGroupId === (editingGroup.policyId || editingGroup.policy_id)}
                onClick={this.confirmRemoveGroup}
              >
                {getText('groupRemove', '解除群聊')}
              </Button>
            ) : null,
            editingGroup && editingGroup.status === 'active' ? (
              <Button
                key="disable"
                danger
                loading={savingGroup}
                onClick={() => this.saveGroup('disabled')}
              >
                {getText('groupDisable', '暂停群授权')}
              </Button>
            ) : null,
            <Button key="cancel" onClick={this.closeGroupModal}>
              {getText('cancel', '取消')}
            </Button>,
            <Button
              key="save"
              type="primary"
              loading={savingGroup}
              disabled={!groupMemberIds.length}
              onClick={() => this.saveGroup('active')}
            >
              {editingGroup && editingGroup.status === 'active'
                ? getText('groupSaveMembers', '保存成员')
                : getText('groupEnable', '启用授权')}
            </Button>
          ].filter(Boolean)}
        >
          {editingGroup && (
            <Descriptions
              className={styles.groupDescriptions}
              size="small"
              column={{ xs: 1, sm: 2 }}
              colon={false}
              items={[
                {
                  key: 'group',
                  label: getText('groupColumnName', '群聊'),
                  children: this.getGroupLabel(editingGroup)
                },
                {
                  key: 'status',
                  label: getText('status', '状态'),
                  children: (
                    <Tag color={editingStatus.color}>{editingStatus.label}</Tag>
                  )
                },
                {
                  key: 'chat-id',
                  label: getText('groupChatId', '群聊标识'),
                  children: (
                    <span className={styles.maskedId}>
                      {editingChatId ? `...${editingChatId.slice(-8)}` : '-'}
                    </span>
                  )
                },
                {
                  key: 'updated-at',
                  label: getText('groupUpdatedAt', '最近更新'),
                  children: formatTime(
                    editingGroup.updatedAt || editingGroup.updated_at
                  )
                }
              ]}
            />
          )}
          <Alert
            className={styles.groupCapabilityNotice}
            showIcon
            type="info"
            message={getText(
              'groupCapabilityNotice',
              '授权能力固定为企业管理员等效能力；不会改变成员在 Rainbond 平台中的真实角色。'
            )}
            description={getText(
              'groupPrimaryAutoIncluded',
              '当前主账号由系统自动加入群授权，无需在成员列表中重复选择。'
            )}
          />
          <div className={styles.groupMemberHeader}>
            <Typography.Text strong>
              {getText('groupAuthorizedMembers', '授权成员')}
            </Typography.Text>
            <Typography.Text type="secondary">
              {getText('groupMemberRequirement', '至少选择 1 名成员')}
            </Typography.Text>
          </div>
          <Select
            mode="multiple"
            showSearch
            allowClear
            maxTagCount="responsive"
            optionFilterProp="label"
            className={styles.groupMemberSelect}
            placeholder={getText('groupMemberPlaceholder', '选择可使用该群的成员')}
            value={groupMemberIds}
            onChange={(value) => this.setState({ groupMemberIds: value })}
            options={memberEmployees.map((employee) => ({
              value: String(employee.user_id),
              label: employee.display_name || employee.username || String(employee.user_id)
            }))}
          />
          <div className={styles.groupMemberSummary}>
            <div>
              <span>{getText('groupSelectedMembers', '已选择')}</span>
              <strong>{groupMemberIds.length}</strong>
            </div>
            <div>
              <span>{getText('groupActiveBinding', '绑定生效')}</span>
              <strong>{selectedActiveCount}</strong>
            </div>
            <div>
              <span>{getText('groupPendingBinding', '待成员绑定')}</span>
              <strong>{selectedPendingCount}</strong>
            </div>
          </div>
          {selectedPendingCount > 0 && (
            <Alert
              className={styles.groupPendingNotice}
              type="warning"
              showIcon
              message={getText(
                'groupPendingBindingNotice',
                '待绑定成员需要先在飞书单聊发送 /bind 邀请码，群授权才会生效。'
              )}
            />
          )}
        </Modal>
      </section>
    )
  }

  copyWithFallback = (text) => {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } finally {
      document.body.removeChild(textarea)
    }
    if (!copied) {
      throw new Error('Copy command was rejected')
    }
  }

  handleCopyCode = () => {
    const { bindingCode } = this.state
    if (!bindingCode) {
      return
    }
    const copyOperation =
      navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(bindingCode.code)
        : Promise.resolve().then(() => this.copyWithFallback(bindingCode.code))
    copyOperation
      .then(() =>
        notification.success({
          message: getText('copySuccess', '绑定码已复制')
        })
      )
      .catch(() =>
        notification.error({
          message: getText('copyError', '无法复制绑定码，请手动复制。')
        })
      )
  }

  handleUnbind = (binding) => {
    Modal.confirm({
      title: getText('unbindTitle', '确认解绑该飞书账号？'),
      content: getText(
        'unbindContent',
        '解绑后，该飞书账号将无法继续使用当前企业身份发起对话。'
      ),
      okText: getText('unbind', '解绑'),
      okType: 'danger',
      cancelText: getText('cancel', '取消'),
      onOk: () => {
        this.setState({ disconnectingId: binding.binding_id })
        return deleteFeishuBinding(binding.binding_id)
          .then(() => {
            if (this.unmounted) {
              return
            }
            notification.success({
              message: getText('unbindSuccess', '飞书账号已解绑')
            })
            this.setState({ disconnectingId: '' })
            return this.loadIntegration()
          })
          .catch(() => {
            if (!this.unmounted) {
              this.setState({ disconnectingId: '' })
              notification.error({
                message: getText('unbindError', '解绑失败，请稍后重试。')
              })
            }
          })
      }
    })
  }

  renderStatus = () => {
    const { status } = this.state
    const connection = getConnectionMeta(status.connection, status.configured)
    return (
      <div className={styles.statusGrid}>
        <div className={styles.statusItem}>
          <span>{getText('enabled', '渠道开关')}</span>
          <Tag color={status.enabled ? 'success' : 'default'}>
            {status.enabled
              ? getText('on', '已启用')
              : getText('off', '未启用')}
          </Tag>
        </div>
        <div className={styles.statusItem}>
          <span>{getText('configured', '应用配置')}</span>
          <Tag color={status.configured ? 'success' : 'warning'}>
            {status.configured
              ? getText('ready', '已配置')
              : getText('notReady', '未配置')}
          </Tag>
        </div>
        <div className={styles.statusItem}>
          <span>{getText('connection', '长连接')}</span>
          <Tag color={connection.color}>{connection.label}</Tag>
        </div>
      </div>
    )
  }

  renderBindingCode = () => {
    const {
      bindingCode,
      bindingTarget,
      secondsRemaining,
      codeExpired
    } = this.state
    if (!bindingCode) {
      return codeExpired ? (
        <Alert
          className={styles.codeExpired}
          type="warning"
          showIcon
          message={getText('codeExpired', '绑定码已过期，请重新生成。')}
        />
      ) : null
    }
    return (
      <div className={styles.codePanel} aria-live="polite">
        {bindingTarget && (
          <div className={styles.codeTargetRow}>
            <span>{getText('targetAccount', '目标账号')}</span>
            <Space size={8} wrap>
              <Tag color={bindingTarget.type === 'primary' ? 'blue' : 'default'}>
                {bindingTarget.typeLabel}
              </Tag>
              <Typography.Text strong>{bindingTarget.username}</Typography.Text>
            </Space>
          </div>
        )}
        <div className={styles.codeLabelRow}>
          <span>{getText('currentCode', '本次绑定码')}</span>
          <span className={styles.countdown}>
            {getText('expiresIn', `${secondsRemaining} 秒后过期`, {
              seconds: secondsRemaining
            })}
          </span>
        </div>
        <div className={styles.codeValueRow}>
          <code>{bindingCode.code}</code>
          <Tooltip title={getText('copy', '复制绑定码')}>
            <Button
              aria-label={getText('copy', '复制绑定码')}
              icon={<CopyOutlined />}
              onClick={this.handleCopyCode}
            />
          </Tooltip>
        </div>
        <div className={styles.bindCommand}>
          {getText('bindCommand', `在飞书单聊发送 /bind ${bindingCode.code}`, {
            code: bindingCode.code
          })}
        </div>
      </div>
    )
  }

  renderBindings = () => {
    const { bindings, primaryAccount, disconnectingId } = this.state
    const primaryBinding = primaryAccount && primaryAccount.binding
    const primaryBindingId = primaryBinding && primaryBinding.binding_id
    const rows = [
      {
        key: 'primary-account',
        accountType: 'primary',
        username:
          (primaryAccount && primaryAccount.username) ||
          (primaryBinding && primaryBinding.username) ||
          getText('currentEnterpriseAdmin', '当前企业管理员'),
        userId:
          (primaryAccount && primaryAccount.user_id) ||
          (primaryBinding && primaryBinding.user_id) ||
          '',
        binding: primaryBinding || null
      },
      ...bindings
        .filter(
          (binding) =>
            !primaryBindingId || binding.binding_id !== primaryBindingId
        )
        .map((binding) => ({
          key: binding.binding_id,
          accountType: 'member',
          username: binding.username || binding.user_id || '-',
          userId: binding.user_id || '',
          binding
        }))
    ]
    const columns = [
      {
        title: getText('rainbondAccount', 'Rainbond 账号'),
        dataIndex: 'username',
        key: 'username',
        width: 190,
        render: (_, record) => (
          <Space direction="vertical" size={0}>
            <Typography.Text strong>{record.username}</Typography.Text>
            {record.userId && record.userId !== record.username && (
              <Typography.Text type="secondary">{record.userId}</Typography.Text>
            )}
          </Space>
        )
      },
      {
        title: getText('accountType', '账号类型'),
        dataIndex: 'accountType',
        key: 'accountType',
        width: 110,
        render: (accountType) => (
          <Tag color={accountType === 'primary' ? 'blue' : 'default'}>
            {accountType === 'primary'
              ? getText('primaryAccount', '主账号')
              : getText('memberAccount', '成员账号')}
          </Tag>
        )
      },
      {
        title: getText('openId', '飞书账号'),
        key: 'feishuAccount',
        width: 180,
        render: (_, record) => (
          <span className={styles.maskedId}>
            {(record.binding && record.binding.open_id_masked) || '-'}
          </span>
        )
      },
      {
        title: getText('status', '状态'),
        key: 'status',
        width: 110,
        render: (_, record) => {
          const binding = record.binding
          const active = binding && binding.status === 'active'
          return (
            <Tag color={active ? 'success' : 'default'}>
              {active
                ? getText('active', '已绑定')
                : binding
                  ? getText('inactive', '已解绑')
                  : getText('unbound', '未绑定')}
            </Tag>
          )
        }
      },
      {
        title: getText('boundAt', '绑定时间'),
        key: 'boundAt',
        width: 190,
        render: (_, record) =>
          formatTime(record.binding && record.binding.bound_at)
      },
      {
        title: getText('snapshotExpiresAt', '身份快照到期时间'),
        key: 'snapshotExpiresAt',
        width: 250,
        render: (_, record) => {
          const binding = record.binding
          const expiresAt = binding && binding.snapshot_expires_at
          const snapshotExpired =
            expiresAt && new Date(expiresAt).getTime() <= Date.now()
          return snapshotExpired ? (
            <Space size={6} wrap>
              <span>{formatTime(expiresAt)}</span>
              <Tag color="warning">
                {getText('snapshotExpired', '身份快照已过期')}
              </Tag>
            </Space>
          ) : (
            formatTime(expiresAt)
          )
        }
      },
      {
        title: getText('action', '操作'),
        key: 'action',
        width: 80,
        fixed: 'right',
        render: (_, record) => {
          const binding = record.binding
          return binding && binding.status === 'active' ? (
            <Tooltip title={getText('unbind', '解绑')}>
              <Button
                className={styles.disconnectButton}
                danger
                aria-label={getText('unbind', '解绑')}
                icon={<DisconnectOutlined />}
                loading={disconnectingId === binding.binding_id}
                onClick={() => this.handleUnbind(binding)}
              />
            </Tooltip>
          ) : null
        }
      }
    ]
    return (
      <Table
        className={styles.bindingTable}
        columns={columns}
        dataSource={rows}
        pagination={false}
        size="middle"
        scroll={{ x: 1110 }}
        rowClassName={(record) =>
          record.accountType === 'primary' ? styles.primaryAccountRow : ''
        }
      />
    )
  }

  renderBindingActions = (generationDisabled) => {
    const {
      employees,
      generatingTarget,
      primaryAccount,
      selectedEmployeeId
    } = this.state
    const primaryName =
      (primaryAccount && primaryAccount.username) ||
      getText('currentEnterpriseAdmin', '当前企业管理员')
    const primaryUserId = primaryAccount && primaryAccount.user_id
    const memberEmployees = employees.filter(
      (employee) =>
        !primaryUserId || String(employee.user_id) !== String(primaryUserId)
    )
    const generationInProgress = !!generatingTarget
    return (
      <div className={styles.bindingActions}>
        <div className={styles.bindingAction}>
          <div className={styles.bindingActionText}>
            <Typography.Text strong>
              {getText('primaryBindingTitle', '主账号绑定')}
            </Typography.Text>
            <Typography.Text type="secondary">
              {getText(
                'currentEnterpriseAdminLabel',
                `当前企业管理员：${primaryName}`,
                { username: primaryName }
              )}
            </Typography.Text>
          </div>
          <Button
            type="primary"
            icon={<KeyOutlined />}
            loading={generatingTarget === 'primary'}
            disabled={generationDisabled || generationInProgress}
            onClick={this.handleGeneratePrimaryCode}
          >
            {getText('generatePrimaryCode', '生成主账号绑定码')}
          </Button>
        </div>
        <div className={styles.bindingAction}>
          <div className={styles.bindingActionText}>
            <Typography.Text strong>
              {getText('memberBindingTitle', '成员账号绑定')}
            </Typography.Text>
            <Typography.Text type="secondary">
              {getText(
                'memberBindingDescription',
                '选择企业成员并生成仅供该成员使用的邀请码'
              )}
            </Typography.Text>
          </div>
          <div className={styles.memberActionControls}>
            <Select
              className={styles.memberSelect}
              showSearch
              allowClear
              optionFilterProp="label"
              placeholder={getText('selectMember', '选择需要邀请的成员')}
              value={selectedEmployeeId || undefined}
              onChange={(value) =>
                this.setState({ selectedEmployeeId: value || '' })
              }
              options={memberEmployees.map((employee) => ({
                value: String(employee.user_id),
                label:
                  employee.display_name ||
                  employee.username ||
                  String(employee.user_id)
              }))}
            />
            <Button
              icon={<UserAddOutlined />}
              loading={generatingTarget === 'member'}
              disabled={
                generationDisabled ||
                generationInProgress ||
                !selectedEmployeeId
              }
              onClick={this.handleGenerateMemberCode}
            >
              {getText('generateMemberInvitation', '生成成员邀请码')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  renderUsageGuideModal = () => {
    const { usageGuideVisible } = this.state
    const steps = [
      {
        title: getText('usagePrimaryTitle', '绑定主账号'),
        description: (
          <Typography.Text>
            {getText(
              'usagePrimaryDescription',
              '企业管理员生成主账号绑定码后，在飞书机器人单聊中发送 /bind CODE。'
            )}
          </Typography.Text>
        )
      },
      {
        title: getText('usageRegisterGroupTitle', '登记群聊'),
        description: (
          <Typography.Text>
            {getText(
              'usageRegisterGroupDescription',
              '将机器人加入目标飞书群，由已绑定的主账号在群内发送 @机器人 /enable-group。'
            )}
          </Typography.Text>
        )
      },
      {
        title: getText('usageAddMembersTitle', '添加并授权成员'),
        description: (
          <Typography.Text>
            {getText(
              'usageAddMembersDescription',
              '先将需要使用的成员拉入飞书群，再回到本页的群聊授权中选择成员并启用授权；主账号会自动加入。'
            )}
          </Typography.Text>
        )
      },
      {
        title: getText('usageBindMembersTitle', '完成成员绑定'),
        description: (
          <Typography.Text>
            {getText(
              'usageBindMembersDescription',
              '管理员为每名成员分别生成邀请码，成员在飞书机器人单聊中发送 /bind CODE。'
            )}
          </Typography.Text>
        )
      },
      {
        title: getText('usageGroupMessageTitle', '在群聊中提问'),
        description: (
          <Typography.Text>
            {getText(
              'usageGroupMessageDescription',
              '已授权且绑定生效的成员在目标群发送 @机器人 + 问题，机器人会在当前群的共享上下文中回复。'
            )}
          </Typography.Text>
        )
      },
      {
        title: getText('usageClearContextTitle', '清除群聊上下文'),
        description: (
          <Typography.Text>
            {getText(
              'usageClearContextDescription',
              '群授权签发管理员在群内发送 @机器人 /clear，并在确认卡片中确认；该操作会清除整个群的共享上下文。'
            )}
          </Typography.Text>
        )
      }
    ]
    return (
      <Modal
        title={getText('usageTitle', '使用说明')}
        open={usageGuideVisible}
        width={720}
        destroyOnClose
        onCancel={() => this.setState({ usageGuideVisible: false })}
        footer={
          <Button
            type="primary"
            onClick={() => this.setState({ usageGuideVisible: false })}
          >
            {getText('usageClose', '知道了')}
          </Button>
        }
      >
        <Alert
          className={styles.guideAlert}
          type="info"
          showIcon
          message={getText(
            'usageDescription',
            '按以下顺序完成账号和群聊接入，命令需要在对应的飞书单聊或群聊中发送。'
          )}
        />
        <Steps
          className={styles.usageSteps}
          direction="vertical"
          size="small"
          current={-1}
          items={steps.map((step) => ({ ...step, status: 'wait' }))}
        />
      </Modal>
    )
  }

  renderConfigSection = () => {
    const { config, savingConfig, testingConfig } = this.state
    const hasSecret = !!(config && config.has_app_secret)
    return (
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <div>
            <h3>飞书应用配置</h3>
            <p>配置企业自建应用后，Agent 会自动建立并维护飞书长连接。</p>
          </div>
          <Button
            type="link"
            icon={<QuestionCircleOutlined />}
            onClick={() => this.setState({ guideVisible: true })}
          >
            如何配置飞书 IM
          </Button>
        </div>
        <Form
          ref={this.configFormRef}
          layout="vertical"
          initialValues={{
            enabled: false,
            app_id: '',
            app_secret: '',
            identity_snapshot_ttl_days: 1
          }}
        >
          <div className={styles.configGrid}>
            <Form.Item
              label="App ID"
              name="app_id"
              rules={[{ required: true, message: '请输入 App ID' }]}
            >
              <Input placeholder="cli_xxxxxxxxx" autoComplete="off" />
            </Form.Item>
            <Form.Item
              label="App Secret"
              name="app_secret"
              extra={
                hasSecret
                  ? '已加密保存。留空保存将保持原 Secret 不变。'
                  : '当前尚未配置 App Secret。'
              }
              rules={[
                {
                  required: !hasSecret,
                  message: '请输入 App Secret'
                }
              ]}
            >
              <Input.Password
                placeholder={hasSecret ? '留空保持不变' : '请输入 App Secret'}
                autoComplete="new-password"
              />
            </Form.Item>
            <Form.Item
              label="授权有效期（天）"
              name="identity_snapshot_ttl_days"
              extra="仅影响新绑定；已有绑定需重新绑定后才会使用新的有效期。"
              rules={[{ required: true, message: '请输入授权有效期' }]}
            >
              <InputNumber min={1} max={30} precision={0} style={{ width: '100%' }} />
            </Form.Item>
            <Form.Item label="启用飞书 IM" name="enabled" valuePropName="checked">
              <Switch />
            </Form.Item>
          </div>
          <Space wrap>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={savingConfig}
              disabled={testingConfig}
              onClick={this.handleSaveConfig}
            >
              保存配置
            </Button>
            <Button
              icon={<ExperimentOutlined />}
              loading={testingConfig}
              disabled={savingConfig}
              onClick={this.handleTestConfig}
            >
              测试连接
            </Button>
          </Space>
        </Form>
      </section>
    )
  }

  renderConfigurationGuide = () => {
    const { guideVisible } = this.state
    const permissions = [
      {
        code: 'im:message.p2p_msg:readonly',
        description: '接收用户发送给机器人的单聊消息。'
      },
      {
        code: 'im:message.group_at_msg:readonly',
        description: '接收群聊中 @机器人的消息。'
      },
      {
        code: 'im:message:send_as_bot',
        description: '以机器人身份回复文本和卡片消息。'
      },
      {
        code: 'cardkit:card:write',
        description: '创建并持续更新流式回答和审批卡片。'
      },
      {
        code: 'cardkit:card:read',
        description: '读取卡片状态，用于恢复和重复回调处理。'
      }
    ]
    return (
      <Modal
        title="飞书 IM 配置指引"
        open={guideVisible}
        width={720}
        destroyOnClose
        onCancel={() => this.setState({ guideVisible: false })}
        footer={
          <Button
            type="primary"
            onClick={() => this.setState({ guideVisible: false })}
          >
            知道了
          </Button>
        }
      >
        <Steps
          direction="vertical"
          size="small"
          items={[
            {
              status: 'process',
              title: '创建企业自建应用并启用机器人',
              description: (
                <Space direction="vertical" size={4}>
                  <Typography.Text>
                    在飞书开发者后台创建“企业自建应用”，不要使用自定义 Webhook
                    机器人。进入“应用能力”添加机器人，并设置机器人名称、头像和应用可用范围。
                  </Typography.Text>
                  <Space size={16} wrap>
                    {guideLink(FEISHU_GUIDE_LINKS.applications, '打开开发者后台')}
                    {guideLink(FEISHU_GUIDE_LINKS.bot, '机器人配置说明')}
                  </Space>
                </Space>
              )
            },
            {
              status: 'process',
              title: '获取应用凭证',
              description: (
                <Typography.Text>
                  在“凭证与基础信息”中复制同一个应用的 App ID 和 App Secret，回到本页面填写。
                </Typography.Text>
              )
            },
            {
              status: 'process',
              title: '开通应用身份权限',
              description: (
                <Space direction="vertical" size={6}>
                  <Typography.Text>
                    在“权限管理”中以应用身份开通以下权限：
                  </Typography.Text>
                  <Space direction="vertical" size={4}>
                    {permissions.map((permission) => (
                      <Space key={permission.code} size={8} wrap>
                        <Typography.Text code copyable>
                          {permission.code}
                        </Typography.Text>
                        <Typography.Text type="secondary">
                          {permission.description}
                        </Typography.Text>
                      </Space>
                    ))}
                  </Space>
                  {guideLink(FEISHU_GUIDE_LINKS.agent, '查看飞书智能体接入说明')}
                </Space>
              )
            },
            {
              status: 'process',
              title: '配置事件和卡片回调',
              description: (
                <Space direction="vertical" size={6}>
                  <Typography.Text>
                    在“事件与回调”中选择“使用长连接接收事件”。添加消息事件和卡片回调：
                  </Typography.Text>
                  <Space size={[6, 6]} wrap>
                    <Typography.Text code copyable>
                      im.message.receive_v1
                    </Typography.Text>
                    <Typography.Text code copyable>
                      card.action.trigger
                    </Typography.Text>
                  </Space>
                  <Typography.Text type="secondary">
                    长连接模式不需要公网 Request URL、Verification Token 或 Encrypt Key。
                  </Typography.Text>
                  {guideLink(FEISHU_GUIDE_LINKS.longConnection, '长连接配置说明')}
                </Space>
              )
            },
            {
              status: 'process',
              title: '发布并完成连接',
              description: (
                <Space direction="vertical" size={4}>
                  <Typography.Text>
                    权限、事件或回调有变化时，需要在“版本管理与发布”中创建并发布新版本，草稿配置不会对正式应用生效。
                  </Typography.Text>
                  <Typography.Text>
                    发布完成后回到本页面，填写凭证、启用飞书 IM、保存配置，再点击“测试连接”确认长连接状态。
                  </Typography.Text>
                </Space>
              )
            }
          ]}
        />
        <Alert
          type="info"
          showIcon
          message="只需准备同一个企业自建应用的 App ID 和 App Secret，并开通相关权限即可。"
          style={{ marginTop: 8 }}
        />
      </Modal>
    )
  }

  renderTestConnectionModal = () => {
    const {
      status,
      loading,
      loadError,
      testingConfig,
      testModalVisible,
      testResult
    } = this.state
    return (
      <Modal
        title="飞书接入与连接测试"
        open={testModalVisible}
        width={720}
        destroyOnClose
        onCancel={() => this.setState({ testModalVisible: false })}
        footer={[
          <Button
            key="close"
            onClick={() => this.setState({ testModalVisible: false })}
          >
            关闭
          </Button>,
          <Button
            key="retry"
            type="primary"
            icon={<ExperimentOutlined />}
            loading={testingConfig}
            onClick={this.handleTestConfig}
          >
            重新测试
          </Button>
        ]}
      >
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {loading && !status ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : loadError || !status ? (
            <Alert
              type="error"
              showIcon
              message={getText(
                'loadError',
                '飞书接入信息加载失败，请稍后重试。'
              )}
            />
          ) : (
            <>
              {this.renderStatus()}
              {!status.enabled && (
                <Alert
                  type="warning"
                  showIcon
                  message={getText(
                    'disabledNotice',
                    '飞书渠道当前未启用，请保存配置并启用飞书 IM。'
                  )}
                />
              )}
              {status.enabled && !status.configured && (
                <Alert
                  type="warning"
                  showIcon
                  message={getText(
                    'unconfiguredNotice',
                    '飞书应用配置不完整，请先配置 App ID 和 App Secret。'
                  )}
                />
              )}
            </>
          )}
          {testingConfig ? (
            <Alert type="info" showIcon message="正在验证飞书应用凭据" />
          ) : (
            testResult && (
              <Alert
                type={testResult.type}
                showIcon
                message={testResult.message}
              />
            )
          )}
        </Space>
      </Modal>
    )
  }

  render() {
    const { status, loading, loadError } = this.state
    const generationDisabled =
      loading || loadError || !status || !status.enabled || !status.configured
    return (
      <div className={styles.tabBody}>
        {this.renderConfigSection()}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <div>
              <h3>{getText('bindingTitle', '账号绑定')}</h3>
              <p>
                {getText(
                  'bindingDescription',
                  '绑定后，可在飞书中使用 AI 助手。'
                )}
              </p>
            </div>
            <Button
              type="link"
              icon={<QuestionCircleOutlined />}
              onClick={() => this.setState({ usageGuideVisible: true })}
            >
              {getText('usageTitle', '使用说明')}
            </Button>
          </div>
          {this.renderBindingActions(generationDisabled)}
          {this.renderBindingCode()}
          {loading && !status ? (
            <Skeleton active paragraph={{ rows: 2 }} title={false} />
          ) : (
            status && !loadError && this.renderBindings()
          )}
        </section>
        {this.renderGroupManagement()}
        {this.renderUsageGuideModal()}
        {this.renderConfigurationGuide()}
        {this.renderTestConnectionModal()}
      </div>
    )
  }
}
