import React, { Component } from 'react'
import { Modal, Form, Input, Button, Space, Select, Tag, Spin, message } from 'antd'
import { CloudUploadOutlined, DatabaseOutlined } from '@ant-design/icons'
import { getStorageList, createBackup } from '@/api'
import styles from './index.less'

export default class ManualBackupModal extends Component {
  formRef = React.createRef()

  constructor(props) {
    super(props)
    this.state = {
      storageList: [],
      loading: false,
      submitting: false,
    }
  }

  componentDidUpdate(prevProps) {
    const { open } = this.props
    if (open && !prevProps.open) {
      // 弹窗打开时重置表单并加载存储列表
      this.formRef.current?.resetFields()
      this.fetchStorageList()
    }
  }

  // 获取存储列表
  fetchStorageList = async () => {
    this.setState({ loading: true })
    try {
      const res = await getStorageList()
      if (res.status === 200) {
        const storageList = (res.data?.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          url: item.endpoint,
          bucket: item.bucket,
          isDefault: item.is_default,
        }))
        this.setState({ storageList })
        // 设置默认存储
        const defaultStorage = storageList.find((item) => item.isDefault)
        if (defaultStorage) {
          this.formRef.current?.setFieldsValue({ storage: defaultStorage.storage_id })
        }
      } else {
        message.error(res.data?.message || '获取存储列表失败')
      }
    } catch (error) {
      message.error('获取存储列表失败')
      console.error(error)
    } finally {
      this.setState({ loading: false })
    }
  }

  handleSubmit = async () => {
    const { onOk } = this.props
    try {
      const values = await this.formRef.current?.validateFields()
      this.setState({ submitting: true })

      const requestData = {
        backup_name: values.name,
        storage_id: values.storage,
      }
      const res = await createBackup(requestData)
      if (res.status === 200) {
        message.success('备份任务创建成功')
        onOk && onOk()
      } else {
        message.error(res.data?.message || '创建备份失败')
      }
    } catch (error) {
      if (error.errorFields) {
        return
      }
      message.error('创建备份失败')
      console.error(error)
    } finally {
      this.setState({ submitting: false })
    }
  }

  render() {
    const { open, onCancel } = this.props
    const { storageList, loading, submitting } = this.state

    return (
      <Modal
        title={
          <span>
            <CloudUploadOutlined /> 手动备份
          </span>
        }
        open={open}
        onCancel={onCancel}
        closable={false}
        footer={
          <Space>
            <Button onClick={onCancel} disabled={submitting}>取消</Button>
            <Button type="primary" onClick={this.handleSubmit} loading={submitting}>
              创建备份
            </Button>
          </Space>
        }
      >
        <Spin spinning={loading}>
          <Form ref={this.formRef} layout="vertical">
            <Form.Item
              label="备份名称"
              name="name"
              rules={[{ required: true, message: '请输入备份名称' }]}
            >
              <Input placeholder="输入备份名称" />
            </Form.Item>
            <Form.Item
              label="选择存储源"
              name="storage"
              rules={[{ required: true, message: '请选择存储源' }]}
            >
              <StorageSelect storageList={storageList} />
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
    const { value, onChange, storageList } = this.props
    const selectedStorageInfo = storageList.find((item) => item.storage_id === value)

    const options = storageList.map((storage) => ({
      value: storage.storage_id,
      label: storage.name,
      storage,
    }))

    return (
      <div>
        <Select
          value={value}
          onChange={onChange}
          options={options}
          placeholder="请选择 S3 存储"
          style={{ width: '100%' }}
          popupMatchSelectWidth={false}
          getPopupContainer={() => document.body}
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
            备份将保存到 {selectedStorageInfo.name} 的 {selectedStorageInfo.bucket} 中
          </div>
        )}
      </div>
    )
  }
}
