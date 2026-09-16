import React, { Component } from 'react'
import { Modal, Button, Form, Select, Tag, Space, Input, Spin, message, Radio } from 'antd'
import { CalendarOutlined, DatabaseOutlined } from '@ant-design/icons'
import {
  getStorageList,
  getSchedule,
  createSchedule,
  updateSchedule,
  deleteSchedule,
} from '@/api'
import styles from './index.less'

// 执行频率选项
const frequencyOptions = [
  { value: 'daily_2am', label: '每天凌晨2点 (0 0 2 * * *)', cron: '0 0 2 * * *' },
  { value: 'daily_4am', label: '每天凌晨4点 (0 0 4 * * *)', cron: '0 0 4 * * *' },
  { value: 'weekly', label: '每周一凌晨2点 (0 0 2 * * 1)', cron: '0 0 2 * * 1' },
  { value: 'monthly', label: '每月1号凌晨2点 (0 0 2 1 * *)', cron: '0 0 2 1 * *' },
  { value: 'custom', label: '自定义 Cron 表达式' },
]

// 自定义时的默认 cron 表达式
const DEFAULT_CUSTOM_CRON = ''

export default class AutoBackupModal extends Component {
  formRef = React.createRef()

  constructor(props) {
    super(props)
    this.state = {
      enabled: false,
      showCronInput: false,
      storageList: [],
      loading: false,
      submitting: false,
      hasExistingSchedule: false, // 是否已有定时任务
    }
  }

  componentDidUpdate(prevProps) {
    const { open } = this.props
    if (open && !prevProps.open) {
      this.fetchData()
    }
  }

  // 获取数据
  fetchData = async () => {
    this.setState({ loading: true })
    try {
      // 并行获取存储列表和定时配置
      const [storageRes, scheduleRes] = await Promise.all([
        getStorageList(),
        getSchedule(),
      ])

      // 处理存储列表
      let storageList = []
      if (storageRes.status === 200) {
        storageList = (storageRes.data?.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          url: item.endpoint,
          bucket: item.bucket,
          isDefault: item.is_default,
        }))
        this.setState({ storageList })
      }

      // 处理定时配置
      if (scheduleRes.status === 200 && scheduleRes.data?.data) {
        const schedule = scheduleRes.data.data
        // 判断是否有已存在的配置（通过 storage_id 是否为空判断）
        const hasExistingSchedule = !!schedule.storage_id

        if (hasExistingSchedule) {
          // 有配置时，enabled 为 true
          this.setState({
            enabled: true,
            hasExistingSchedule: true,
          })

          // 匹配预设频率
          const matchedFrequency = frequencyOptions.find(f => f.cron === schedule.cron_expr)
          const frequency = matchedFrequency ? matchedFrequency.value : 'custom'
          this.setState({ showCronInput: frequency === 'custom' })

          this.formRef.current?.setFieldsValue({
            enabled: true,
            frequency,
            storage: schedule.storage_id,
            cronExpression: schedule.cron_expr,
          })
        } else {
          // 无定时配置，设置默认值
          this.setDefaultValues(storageList)
        }
      } else {
        // 无定时配置，设置默认值
        this.setDefaultValues(storageList)
      }
    } catch (error) {
      message.error('获取数据失败')
      console.error(error)
    } finally {
      this.setState({ loading: false })
    }
  }

  // 设置默认值
  setDefaultValues = (storageList) => {
    this.setState({
      enabled: false,
      hasExistingSchedule: false,
      showCronInput: false,
    })
    const defaultStorage = storageList.find(item => item.isDefault)
    this.formRef.current?.setFieldsValue({
      enabled: false,
      frequency: 'daily_2am',
      storage: defaultStorage?.storage_id || '',
      cronExpression: '0 0 2 * * *',
    })
  }

  handleEnabledChange = (e) => {
    this.setState({ enabled: e.target.value })
  }

  handleFrequencyChange = (value) => {
    this.setState({ showCronInput: value === 'custom' })
    // 如果选择了预设频率，自动设置 cron 表达式
    const matched = frequencyOptions.find(f => f.value === value)
    if (matched && matched.cron) {
      this.formRef.current?.setFieldsValue({ cronExpression: matched.cron })
    } else if (value === 'custom') {
      // 自定义时设置默认值，避免与预设冲突
      this.formRef.current?.setFieldsValue({ cronExpression: DEFAULT_CUSTOM_CRON })
    }
  }

  handleSubmit = async () => {
    const { onOk } = this.props
    const { enabled, hasExistingSchedule } = this.state

    this.setState({ submitting: true })
    try {
      // 如果关闭且已有配置，执行删除
      if (!enabled && hasExistingSchedule) {
        const res = await deleteSchedule()
        if (res.status === 200) {
          message.success('已关闭自动备份')
          this.setState({ hasExistingSchedule: false }) // 重置状态，再开启时走新建逻辑
          onOk && onOk()
        } else {
          message.error(res.data?.message || '关闭失败')
        }
        return
      }

      // 如果关闭且无配置，直接关闭弹窗
      if (!enabled && !hasExistingSchedule) {
        onOk && onOk()
        return
      }

      // 开启时，验证表单并保存
      const values = await this.formRef.current?.validateFields()

      // 获取 cron 表达式
      let cronExpr = values.cronExpression
      if (values.frequency !== 'custom') {
        const matched = frequencyOptions.find(f => f.value === values.frequency)
        cronExpr = matched?.cron || cronExpr
      }

      const requestData = {
        storage_id: values.storage,
        cron_expr: cronExpr,
      }

      let res
      console.log(hasExistingSchedule,"hasExistingSchedule");

      if (hasExistingSchedule) {
        res = await updateSchedule(requestData)
      } else {
        res = await createSchedule(requestData)
      }

      if (res.status === 200) {
        message.success('保存成功')
        onOk && onOk()
      } else {
        message.error(res.data?.message || '保存失败')
      }
    } catch (error) {
      if (error.errorFields) {
        return
      }
      message.error('操作失败')
      console.error(error)
    } finally {
      this.setState({ submitting: false })
    }
  }

  render() {
    const { open, onCancel } = this.props
    const { enabled, showCronInput, storageList, loading, submitting } = this.state

    const storageOptions = storageList.map((storage) => ({
      value: storage.storage_id,
      label: storage.name,
      storage,
    }))

    return (
      <Modal
        title={
          <span>
            <CalendarOutlined /> 自动化备份策略
          </span>
        }
        open={open}
        onCancel={onCancel}
        closable={false}
        width={560}
        footer={
          <Space>
            <Button onClick={onCancel} disabled={submitting}>取消</Button>
            <Button type="primary" onClick={this.handleSubmit} loading={submitting}>
              保存
            </Button>
          </Space>
        }
      >
        <Spin spinning={loading}>
          <Form ref={this.formRef} layout="vertical">
            <Form.Item label="启用自动备份" name="enabled">
              <Radio.Group onChange={this.handleEnabledChange}>
                <Radio value={true}>开启</Radio>
                <Radio value={false}>关闭</Radio>
              </Radio.Group>
            </Form.Item>

            <Form.Item label="执行频率" name="frequency">
              <Select options={frequencyOptions} onChange={this.handleFrequencyChange} disabled={!enabled} />
            </Form.Item>

            {showCronInput && (
              <Form.Item
                label="Cron 表达式"
                name="cronExpression"
                rules={[{ required: enabled, message: '请输入 Cron 表达式' }]}
                extra="6位格式：秒 分 时 日 月 周"
              >
                <Input disabled={!enabled} />
              </Form.Item>
            )}

            <Form.Item
              label="选择存储源"
              name="storage"
              rules={[{ required: enabled, message: '请选择存储源' }]}
            >
              <StorageSelect storageList={storageList} options={storageOptions} disabled={!enabled} />
            </Form.Item>
          </Form>
        </Spin>
      </Modal>
    )
  }
}

// 自定义存储选择组件
class StorageSelect extends Component {
  render() {
    const { value, onChange, storageList, options, disabled } = this.props
    const selectedStorageInfo = storageList.find((item) => item.storage_id === value)

    return (
      <div>
        <Select
          value={value}
          onChange={onChange}
          options={options}
          placeholder="请选择存储源"
          style={{ width: '100%' }}
          popupMatchSelectWidth={false}
          getPopupContainer={() => document.body}
          disabled={disabled}
          optionRender={(option) => (
            <div className={styles.storageOption}>
              <DatabaseOutlined className={styles.storageIcon} />
              <span className={styles.storageName}>{option.data.storage.name}</span>
              <span className={styles.storageUrl}>- {option.data.storage.url}</span>
              {option.data.storage.isDefault && <Tag color="blue">默认</Tag>}
            </div>
          )}
        />
        {selectedStorageInfo && (
          <div className={styles.storageTip}>
            自动备份将保存到 {selectedStorageInfo.name} 的 {selectedStorageInfo.bucket} 中
          </div>
        )}
      </div>
    )
  }
}
