import React, { Component } from 'react'
import {
  Button,
  Card,
  Col,
  Form,
  Input,
  Modal,
  Row,
  Select,
  Spin,
  Switch,
  notification,
} from 'antd'
import { getEnterpriseId } from './helpers'

const { Option } = Select

export default class AgentConfigurationTab extends Component {
  constructor(props) {
    super(props)
    this.formRef = React.createRef()
    this.state = {
      config: {},
      loading: false,
      saving: false,
      clearing: false,
    }
  }

  componentDidMount() {
    this.fetchConfig()
  }

  dispatchAgentConfig = (type, payload, callback) => {
    const { dispatch } = this.props
    if (typeof dispatch !== 'function') {
      notification.error({ message: '无法访问宿主配置接口' })
      return false
    }
    dispatch({ type, payload, callback })
    return true
  }

  setFormValues = (config = {}) => {
    if (!this.formRef.current) {
      return
    }
    this.formRef.current.setFieldsValue({
      openai_api_key: '',
      openai_model: config.openai_model || '',
      openai_base_url: config.openai_base_url || '',
      llm_thinking_enabled: !!config.llm_thinking_enabled,
      llm_reasoning_effort: config.llm_reasoning_effort || 'medium',
    })
  }

  resetFormValues = () => {
    if (!this.formRef.current) {
      return
    }
    this.formRef.current.setFieldsValue({
      openai_api_key: '',
      openai_model: '',
      openai_base_url: '',
      llm_thinking_enabled: false,
      llm_reasoning_effort: 'medium',
    })
  }

  fetchConfig = () => {
    const eid = getEnterpriseId(this.props)
    if (!eid) {
      notification.error({ message: '无法获取企业 ID' })
      return
    }
    this.setState({ loading: true })
    const dispatched = this.dispatchAgentConfig(
      'global/fetchAgentLlmConfig',
      { eid },
      (res) => {
        const config = (res && res.bean) || {}
        this.setState({ config, loading: false })
        this.setFormValues(config)
      }
    )
    if (!dispatched) {
      this.setState({ loading: false })
    }
  }

  handleSubmit = () => {
    const eid = getEnterpriseId(this.props)
    if (!eid || !this.formRef.current) {
      return
    }
    this.formRef.current.validateFields().then((values) => {
      this.setState({ saving: true })
      const dispatched = this.dispatchAgentConfig(
        'global/updateAgentLlmConfig',
        {
          eid,
          openai_api_key: values.openai_api_key,
          openai_model: values.openai_model,
          openai_base_url: values.openai_base_url,
          llm_thinking_enabled: !!values.llm_thinking_enabled,
          llm_reasoning_effort: values.llm_reasoning_effort,
        },
        (res) => {
          const config = (res && res.bean) || {}
          this.setState({ config, saving: false })
          this.setFormValues(config)
          notification.success({ message: 'Agent 配置已保存' })
        }
      )
      if (!dispatched) {
        this.setState({ saving: false })
      }
    })
  }

  handleClearConfig = () => {
    const eid = getEnterpriseId(this.props)
    if (!eid) {
      return
    }
    Modal.confirm({
      title: '确认清空 Agent 配置？',
      content: '清空后将删除接口密钥、模型名称和接口地址等配置，Agent 会在重新配置前不可用。',
      okText: '清空配置',
      okType: 'danger',
      cancelText: '取消',
      onOk: () => {
        this.setState({ clearing: true })
        const dispatched = this.dispatchAgentConfig(
          'global/clearAgentLlmConfig',
          { eid },
          (res) => {
            const config = (res && res.bean) || {}
            this.setState({ config, clearing: false })
            this.resetFormValues()
            notification.success({ message: 'Agent 配置已清空' })
          }
        )
        if (!dispatched) {
          this.setState({ clearing: false })
        }
      },
    })
  }

  validateBaseUrl = (_, value) => {
    if (!value || /^https?:\/\//.test(value)) {
      return Promise.resolve()
    }
    return Promise.reject(new Error('请输入以 http:// 或 https:// 开头的地址'))
  }

  renderApiKeyExtra = () => {
    const { config } = this.state
    if (config.openai_api_key_set) {
      return `当前已配置：${config.openai_api_key_masked || '********'}，留空保存即保持不变，重新输入可替换当前密钥。`
    }
    return '当前未配置密钥'
  }

  render() {
    const { config, loading, saving, clearing } = this.state
    const apiKeyConfigured = !!config.openai_api_key_set
    const actionLoading = saving || clearing

    return (
      <Spin spinning={loading}>
        <Card style={{ padding: 24 }}>
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 16, fontWeight: 600 }}>Agent 配置</div>
            <div style={{ color: '#667085', marginTop: 4 }}>
              配置 Web Agent、定时任务和飞书 IM 共用的模型服务。
            </div>
          </div>
          <Form
            ref={this.formRef}
            layout="vertical"
            initialValues={{
              llm_thinking_enabled: false,
              llm_reasoning_effort: 'medium',
            }}
          >
            <Row gutter={24}>
              <Col xs={24} lg={12}>
                <Form.Item
                  label="接口密钥"
                  name="openai_api_key"
                  extra={this.renderApiKeyExtra()}
                  rules={[{ required: !apiKeyConfigured, message: '请输入接口密钥' }]}
                >
                  <Input.Password
                    autoComplete="new-password"
                    placeholder={apiKeyConfigured ? '留空则保持当前密钥不变' : '请输入接口密钥'}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item
                  label="接口地址"
                  name="openai_base_url"
                  rules={[
                    { required: true, message: '请输入接口地址' },
                    { validator: this.validateBaseUrl },
                  ]}
                >
                  <Input placeholder="请输入 OpenAI 兼容接口地址" />
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={24}>
              <Col xs={24} lg={12}>
                <Form.Item
                  label="模型名称"
                  name="openai_model"
                  rules={[{ required: true, message: '请输入模型名称' }]}
                >
                  <Input placeholder="请输入模型名称，例如 gpt-4o-mini" />
                </Form.Item>
              </Col>
              <Col xs={24} lg={12}>
                <Form.Item
                  label="推理强度"
                  name="llm_reasoning_effort"
                  rules={[{ required: true, message: '请选择推理强度' }]}
                >
                  <Select placeholder="请选择推理强度">
                    <Option value="low">低</Option>
                    <Option value="medium">中</Option>
                    <Option value="high">高</Option>
                  </Select>
                </Form.Item>
              </Col>
            </Row>
            <Row gutter={24}>
              <Col span={24}>
                <Form.Item label="启用思考" name="llm_thinking_enabled" valuePropName="checked">
                  <Switch />
                </Form.Item>
              </Col>
            </Row>
            <div style={{ textAlign: 'center' }}>
              <Button type="primary" loading={saving} disabled={clearing} onClick={this.handleSubmit}>
                保存配置
              </Button>
              <Button
                loading={clearing}
                disabled={actionLoading && !clearing}
                style={{ marginLeft: 12 }}
                onClick={this.handleClearConfig}
              >
                清空配置
              </Button>
            </div>
          </Form>
        </Card>
      </Spin>
    )
  }
}
