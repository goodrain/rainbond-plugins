import React, { Component } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  Modal,
  Row,
  Space,
  Table,
  Tag,
  notification,
} from 'antd'
import {
  CloudSyncOutlined,
  DeleteOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import { getEnterpriseId } from './helpers'
import {
  bootstrapRegionKubernetesCredential,
  deleteKubernetesCredential,
  ensureAgentCredentialEncryptionKey,
  importKubernetesCredential,
  queryAgentCredentialEncryptionKey,
  queryKubernetesCredentialEncryptionStatus,
  queryKubernetesCredentials,
  validateKubernetesCredential,
} from '../../api'

const { TextArea } = Input

const statusMeta = {
  active: { color: 'success', text: '可用' },
  invalid: { color: 'error', text: '异常' },
  expired: { color: 'warning', text: '已过期' },
  disabled: { color: 'default', text: '已禁用' },
}

const profileMeta = {
  ops: { color: 'processing', text: '运维' },
  readonly: { color: 'cyan', text: '只读' },
}

const encryptionStatusMeta = {
  ready: { type: 'success', text: '凭据加密密钥已就绪' },
  legacy_ready: { type: 'success', text: '兼容加密密钥已就绪' },
  missing: { type: 'warning', text: '凭据加密密钥尚未初始化' },
  recovery_required: { type: 'error', text: '凭据加密密钥需要恢复' },
  restarting: { type: 'info', text: 'Agent API 正在重启' },
  unavailable: { type: 'error', text: '暂时无法读取凭据加密状态' },
}

const getCurrentRegionName = (props = {}) => {
  const fromProps =
    props.regionName ||
    props.baseInfo?.region_name ||
    props.baseInfo?.regionName ||
    props.match?.params?.regionID
  if (fromProps) {
    return fromProps
  }
  const hash = window.location.hash || ''
  const searchParams = new URLSearchParams(hash.split('?')[1] || '')
  return searchParams.get('regionName') || 'rainbond'
}

const getResponsePayload = (res) => {
  if (res && res.data) {
    return res.data
  }
  return res || {}
}

const getAgentEncryptionStatus = (res) => {
  const payload = getResponsePayload(res)
  return (payload && payload.data) || payload || {}
}

const getConsoleBean = (res) => {
  const payload = getResponsePayload(res)
  return (payload && payload.data && payload.data.bean) || payload.bean || {}
}

const getErrorCode = (error) =>
  error?.code ||
  error?.response?.data?.msg ||
  error?.response?.data?.error?.code ||
  ''

export default class KubernetesCredentialsTab extends Component {
  constructor(props) {
    super(props)
    this.credentialFormRef = React.createRef()
    this.pollWaiters = new Map()
    this.unmounted = false
    this.encryptionInitializationPromise = null
    this.state = {
      credentials: [],
      credentialLoading: false,
      importVisible: false,
      importing: false,
      opsBootstrapLoading: false,
      validatingId: '',
      deletingId: '',
      encryptionStatus: null,
      persistedEncryptionStatus: null,
      encryptionStatusLoading: false,
      encryptionInitializing: false,
    }
  }

  componentDidMount() {
    this.fetchCredentials()
    this.fetchEncryptionStatus()
  }

  componentWillUnmount() {
    this.unmounted = true
    this.pollWaiters.forEach((resolve, timer) => {
      clearTimeout(timer)
      resolve(false)
    })
    this.pollWaiters.clear()
  }

  setStateIfMounted = (nextState, callback) => {
    if (!this.unmounted) {
      this.setState(nextState, callback)
    }
  }

  fetchEncryptionStatus = () => {
    const eid = getEnterpriseId(this.props)
    const regionName = getCurrentRegionName(this.props)
    if (!eid || !regionName) {
      this.setStateIfMounted({ encryptionStatus: { status: 'unavailable' } })
      return Promise.resolve(null)
    }
    this.setStateIfMounted({ encryptionStatusLoading: true })
    return Promise.all([
      queryKubernetesCredentialEncryptionStatus(),
      queryAgentCredentialEncryptionKey(eid, regionName).catch(() => null),
    ])
      .then(([agentResponse, consoleResponse]) => {
        const encryptionStatus = getAgentEncryptionStatus(agentResponse)
        this.setStateIfMounted({
          encryptionStatus,
          persistedEncryptionStatus: consoleResponse
            ? getConsoleBean(consoleResponse)
            : null,
          encryptionStatusLoading: false,
        })
        return encryptionStatus
      })
      .catch(() => {
        this.setStateIfMounted({
          encryptionStatus: { status: 'unavailable' },
          encryptionStatusLoading: false,
        })
        return null
      })
  }

  waitForPoll = (delay) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pollWaiters.delete(timer)
        resolve(true)
      }, delay)
      this.pollWaiters.set(timer, resolve)
    })

  pollCredentialEncryptionStatus = async () => {
    const delays = [2000, 2000, 3000, 3000, 5000]
    const deadline = Date.now() + 90000
    let attempt = 0
    while (!this.unmounted && Date.now() < deadline) {
      const active = await this.waitForPoll(delays[Math.min(attempt, delays.length - 1)])
      if (!active || this.unmounted) {
        throw Object.assign(new Error('操作已取消'), { code: 'poll_cancelled' })
      }
      attempt += 1
      try {
        const response = await queryKubernetesCredentialEncryptionStatus()
        const status = getAgentEncryptionStatus(response)
        if (status.status === 'ready' || status.status === 'legacy_ready') {
          this.setStateIfMounted({ encryptionStatus: status })
          return status
        }
        if (status.status === 'recovery_required') {
          throw Object.assign(new Error('历史密文需要使用原加密密钥恢复'), {
            code: 'credential_key_recovery_required',
          })
        }
      } catch (error) {
        if (getErrorCode(error) === 'credential_key_recovery_required') {
          throw error
        }
      }
    }
    throw Object.assign(new Error('密钥已保存，Agent API 重启尚未完成，请稍后重试'), {
      code: 'agent_restart_timeout',
    })
  }

  initializeCredentialEncryptionKey = async () => {
    if (this.encryptionInitializationPromise) {
      return this.encryptionInitializationPromise
    }
    const eid = getEnterpriseId(this.props)
    const regionName = getCurrentRegionName(this.props)
    this.setStateIfMounted({
      encryptionInitializing: true,
      encryptionStatus: { status: 'restarting' },
    })
    this.encryptionInitializationPromise = (async () => {
      try {
        await ensureAgentCredentialEncryptionKey(eid, regionName)
        const status = await this.pollCredentialEncryptionStatus()
        await this.fetchEncryptionStatus()
        return status
      } catch (error) {
        await this.fetchEncryptionStatus()
        throw error
      }
    })()
    try {
      return await this.encryptionInitializationPromise
    } finally {
      this.encryptionInitializationPromise = null
      this.setStateIfMounted({ encryptionInitializing: false })
    }
  }

  confirmCredentialEncryptionInitialization = () =>
    new Promise((resolve, reject) => {
      Modal.confirm({
        title: '初始化凭据加密密钥',
        content:
          '系统将自动生成不可回显的随机密钥并重启 Agent API。重启期间 Web Agent、定时任务和飞书 IM 可能短暂中断。',
        okText: '自动生成并启用',
        cancelText: '取消',
        onOk: () =>
          this.initializeCredentialEncryptionKey()
            .then((status) => {
              resolve(status)
              return status
            })
            .catch((error) => {
              reject(error)
              throw error
            }),
        onCancel: () => resolve(null),
      })
    })

  ensureCredentialEncryptionReady = async (continueAction) => {
    const response = await queryKubernetesCredentialEncryptionStatus()
    const status = getAgentEncryptionStatus(response)
    this.setStateIfMounted({ encryptionStatus: status })
    if (status.status === 'ready' || status.status === 'legacy_ready') {
      return continueAction()
    }
    if (status.status === 'recovery_required') {
      throw Object.assign(new Error('检测到历史密文，请恢复原加密密钥后重试'), {
        code: 'credential_key_recovery_required',
      })
    }
    if (status.status !== 'missing') {
      throw Object.assign(new Error('无法确认凭据加密状态，请稍后重试'), {
        code: 'agent_encryption_status_unavailable',
      })
    }
    const initialized = await this.confirmCredentialEncryptionInitialization()
    if (!initialized) return null
    return continueAction()
  }

  notifyEncryptionError = (error, fallbackMessage) => {
    if (getErrorCode(error) === 'poll_cancelled') return
    notification.error({
      message:
        getErrorCode(error) === 'credential_key_recovery_required'
          ? '需要恢复原凭据加密密钥'
          : fallbackMessage,
      description: error?.message,
    })
  }

  handleInitializeEncryptionKey = () => {
    this.confirmCredentialEncryptionInitialization()
      .then((status) => {
        if (status) notification.success({ message: '凭据加密密钥已启用' })
      })
      .catch((error) => this.notifyEncryptionError(error, '初始化凭据加密密钥失败'))
  }

  fetchCredentials = () => {
    this.setState({ credentialLoading: true })
    queryKubernetesCredentials()
      .then((res) => {
        const payload = getResponsePayload(res)
        const items =
          (payload && (payload.items || (payload.bean && payload.bean.items))) || []
        this.setState({ credentials: items, credentialLoading: false })
      })
      .catch((error) => {
        this.setState({ credentialLoading: false })
        notification.error({
          message: '获取 Kubernetes 凭据失败',
          description: error.message,
        })
      })
  }

  openImportModal = () => {
    this.setState({ importVisible: true }, () => {
      if (this.credentialFormRef.current) {
        this.credentialFormRef.current.setFieldsValue({
          enterprise_id: getEnterpriseId(this.props),
          region_name: getCurrentRegionName(this.props),
          region_alias: '',
          kubeconfig: '',
        })
      }
    })
  }

  handleImportCredential = () => {
    if (!this.credentialFormRef.current) {
      return
    }
    this.credentialFormRef.current.validateFields().then(async (values) => {
      this.setStateIfMounted({ importing: true })
      try {
        const result = await this.ensureCredentialEncryptionReady(() =>
          importKubernetesCredential(values)
        )
        if (result) {
          notification.success({ message: 'Kubernetes 凭据已导入' })
          this.setStateIfMounted({ importVisible: false })
          this.fetchCredentials()
        }
      } catch (error) {
        this.notifyEncryptionError(error, '导入 Kubernetes 凭据失败')
      } finally {
        this.setStateIfMounted({ importing: false })
      }
    })
  }

  handleBootstrapRegionCredential = () => {
    const eid = getEnterpriseId(this.props)
    const regionName = getCurrentRegionName(this.props)
    if (!eid || !regionName) {
      notification.error({ message: '无法获取企业或集群信息' })
      return
    }

    this.setStateIfMounted({ opsBootstrapLoading: true })
    this.ensureCredentialEncryptionReady(() =>
      bootstrapRegionKubernetesCredential(eid, regionName, {
        credential_profile: 'ops',
        context_id: regionName,
        service_account: 'rainbond-agent',
      })
    )
      .then((result) => {
        if (!result) return
        notification.success({
          message: '当前 Region 运维凭据已生成并导入',
        })
        this.fetchCredentials()
      })
      .catch((error) => {
        this.notifyEncryptionError(error, '生成运维凭据失败')
      })
      .finally(() => this.setStateIfMounted({ opsBootstrapLoading: false }))
  }

  handleValidateCredential = (record) => {
    this.setState({ validatingId: record.credential_id })
    validateKubernetesCredential(record.credential_id)
      .then((res) => {
        const payload = getResponsePayload(res)
        const readable = !!(payload && payload.readable)
        notification[readable ? 'success' : 'warning']({
          message: readable ? '凭据校验通过' : '凭据校验失败',
          description: payload && payload.error,
        })
        this.setState({ validatingId: '' })
        this.fetchCredentials()
      })
      .catch((error) => {
        this.setState({ validatingId: '' })
        notification.error({
          message: '凭据校验失败',
          description: error.message,
        })
      })
  }

  handleDeleteCredential = (record) => {
    Modal.confirm({
      title: '确认删除该 Kubernetes 凭据？',
      content: `${record.region_name || ''} / ${record.context_id || ''} 删除后，Agent 将无法再使用该凭据访问集群；如需恢复，请重新生成或导入。`,
      okText: '删除',
      okType: 'danger',
      cancelText: '取消',
      onOk: () => {
        this.setState({ deletingId: record.credential_id })
        return deleteKubernetesCredential(record.credential_id)
          .then(() => {
            notification.success({ message: 'Kubernetes 凭据已删除' })
            this.setState({ deletingId: '' })
            this.fetchCredentials()
          })
          .catch((error) => {
            this.setState({ deletingId: '' })
            notification.error({
              message: '删除 Kubernetes 凭据失败',
              description: error.message,
            })
          })
      },
    })
  }

  renderCredentialStatus = (status) => {
    const meta = statusMeta[status] || {
      color: 'default',
      text: status || '-',
    }
    return <Tag color={meta.color}>{meta.text}</Tag>
  }

  renderCredentialProfile = (profile) => {
    const meta = profileMeta[profile || 'ops'] || {
      color: 'default',
      text: profile || '-',
    }
    return <Tag color={meta.color}>{meta.text}</Tag>
  }

  render() {
    const {
      credentials,
      credentialLoading,
      importVisible,
      importing,
      opsBootstrapLoading,
      validatingId,
      deletingId,
      encryptionStatus,
      encryptionStatusLoading,
      encryptionInitializing,
    } = this.state
    const columns = [
      {
        title: '集群',
        dataIndex: 'region_name',
        width: 140,
        fixed: 'left',
      },
      {
        title: 'Context',
        dataIndex: 'context_id',
        width: 190,
      },
      {
        title: '权限',
        dataIndex: 'credential_profile',
        width: 90,
        render: this.renderCredentialProfile,
      },
      {
        title: 'API Server',
        dataIndex: 'cluster_server',
        ellipsis: true,
      },
      {
        title: '来源',
        dataIndex: 'source',
        width: 110,
      },
      {
        title: '状态',
        dataIndex: 'status',
        width: 90,
        render: this.renderCredentialStatus,
      },
      {
        title: '操作',
        key: 'operation',
        width: 150,
        fixed: 'right',
        render: (_, record) => (
          <Space>
            <Button
              type="link"
              size="small"
              loading={validatingId === record.credential_id}
              onClick={() => this.handleValidateCredential(record)}
            >
              校验
            </Button>
            <Button
              type="link"
              size="small"
              danger
              icon={<DeleteOutlined />}
              loading={deletingId === record.credential_id}
              onClick={() => this.handleDeleteCredential(record)}
            >
              删除
            </Button>
          </Space>
        ),
      },
    ]

    return (
      <Card style={{ padding: 24 }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            gap: 16,
            marginBottom: 16,
          }}
        >
          <div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>
              Kubernetes 多集群凭据
            </div>
            <div style={{ color: '#667085', marginTop: 4 }}>
              Web Agent、MCP 和飞书 IM 共用同一套运维凭据；当前 Region
              可自动生成，其他集群可手工导入 kubeconfig。
            </div>
          </div>
          <Space wrap style={{ marginLeft: 'auto' }}>
            <Button
              icon={<CloudSyncOutlined />}
              loading={opsBootstrapLoading}
              onClick={this.handleBootstrapRegionCredential}
            >
              生成当前 Region 运维凭据
            </Button>
            <Button
              type="primary"
              icon={<UploadOutlined />}
              onClick={this.openImportModal}
            >
              导入 kubeconfig
            </Button>
          </Space>
        </div>
        <Alert
          showIcon
          type={
            encryptionStatusLoading
              ? 'info'
              : (encryptionStatusMeta[encryptionStatus?.status] || {}).type || 'info'
          }
          message={
            encryptionStatusLoading
              ? '正在检查凭据加密密钥'
              : (encryptionStatusMeta[encryptionStatus?.status] || {}).text ||
                '凭据加密状态未知'
          }
          description={
            encryptionStatus?.status === 'recovery_required'
              ? '现有 Kubernetes 凭据或飞书 App Secret 无法使用当前密钥解密。请恢复原环境变量，自动生成已被禁用。'
              : encryptionStatus?.status === 'restarting'
                ? '密钥已保存，等待 Agent API 加载新配置后将自动继续原操作。'
                : undefined
          }
          action={
            encryptionStatus?.status === 'missing' ? (
              <Button
                size="small"
                type="primary"
                loading={encryptionInitializing}
                onClick={this.handleInitializeEncryptionKey}
              >
                自动生成并启用
              </Button>
            ) : null
          }
          style={{ marginBottom: 16 }}
        />
        <Table
          rowKey="credential_id"
          loading={credentialLoading}
          columns={columns}
          dataSource={credentials}
          pagination={false}
          scroll={{ x: 1080 }}
        />
        <Modal
          title="导入 Kubernetes kubeconfig"
          open={importVisible}
          onOk={this.handleImportCredential}
          onCancel={() => this.setState({ importVisible: false })}
          confirmLoading={importing}
          width={760}
          destroyOnClose
        >
          <Form ref={this.credentialFormRef} layout="vertical">
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item
                  label="企业 ID"
                  name="enterprise_id"
                  rules={[{ required: true, message: '请输入企业 ID' }]}
                >
                  <Input />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  label="集群 ID"
                  name="region_name"
                  rules={[{ required: true, message: '请输入集群 ID' }]}
                >
                  <Input />
                </Form.Item>
              </Col>
            </Row>
            <Form.Item label="集群名称" name="region_alias">
              <Input />
            </Form.Item>
            <Form.Item
              label="kubeconfig"
              name="kubeconfig"
              rules={[{ required: true, message: '请输入 kubeconfig' }]}
            >
              <TextArea rows={12} />
            </Form.Item>
          </Form>
        </Modal>
      </Card>
    )
  }
}
