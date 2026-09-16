import React, { Component } from 'react'
import { Modal, Button, Table, Tag, Space, Tooltip, Form, Input, Checkbox, Row, Col, message, Popconfirm, Spin } from 'antd'
import {
  DatabaseOutlined,
  PlusOutlined,
  CheckCircleOutlined,
  EditOutlined,
  DeleteOutlined,
  LoadingOutlined,
} from '@ant-design/icons'
import {
  getStorageList,
  createStorage,
  updateStorage,
  deleteStorage,
  testStorageConnection,
} from '@/api'
import styles from './index.less'

export default class S3StorageModal extends Component {
  formRef = React.createRef()

  constructor(props) {
    super(props)
    this.state = {
      dataSource: [],
      loading: false,
      viewMode: 'list', // 'list' 或 'form'
      editingRecord: null, // 编辑时的记录
      submitting: false,
      testingId: null, // 正在测试连接的存储 ID
    }
  }

  componentDidUpdate(prevProps) {
    const { open } = this.props
    // 弹窗打开时加载数据
    if (open && !prevProps.open) {
      this.fetchStorageList()
    }
    // 弹窗关闭时重置视图
    if (!open && prevProps.open) {
      this.setState({ viewMode: 'list', editingRecord: null })
    }
  }

  // 获取存储列表
  fetchStorageList = async () => {
    this.setState({ loading: true })
    try {
      const res = await getStorageList()
      if (res.status === 200) {
        // 转换字段名以匹配组件
        const dataSource = (res.data.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          endpoint: item.endpoint,
          bucket: item.bucket,
          region: item.region,
          accessKey: item.access_key,
          secretKey: item.secret_key,
          isDefault: item.is_default,
          isSystem: item.is_system,
          enabled: item.enabled,
        }))
        this.setState({ dataSource })
      } else {
        message.error(res.message || '获取存储列表失败')
      }
    } catch (error) {
      message.error('获取存储列表失败')
      console.error(error)
    } finally {
      this.setState({ loading: false })
    }
  }

  // 测试连接
  handleTestConnection = async (record) => {
    this.setState({ testingId: record.id })
    try {
      const res = await testStorageConnection(record.id)
      if (res.status === 200 && res.data?.data?.success) {
        message.success(res.data.data.message || '连接成功')
      } else {
        message.error(res.data?.data?.message || res.data?.message || '连接测试失败')
      }
    } catch (error) {
      message.error('连接测试失败')
      console.error(error)
    } finally {
      this.setState({ testingId: null })
    }
  }

  // 编辑
  handleEdit = (record) => {
    this.setState({ viewMode: 'form', editingRecord: record }, () => {
      this.formRef.current?.setFieldsValue({
        name: record.name,
        endpoint: record.endpoint,
        bucket: record.bucket,
        region: record.region,
        accessKey: record.accessKey,
        secretKey: record.secretKey, // 编辑时回显真实密钥
        isDefault: record.isDefault,
      })
    })
  }

  // 删除
  handleDelete = async (record) => {
    try {
      const res = await deleteStorage(record.id)
      if (res.status === 200) {
        message.success('删除成功')
        this.fetchStorageList()
      } else {
        message.error(res.data?.message || '删除失败')
      }
    } catch (error) {
      message.error('删除失败')
      console.error(error)
    }
  }

  // 显示添加表单
  handleShowAddForm = () => {
    this.setState({ viewMode: 'form', editingRecord: null }, () => {
      this.formRef.current?.resetFields()
    })
  }

  // 返回列表
  handleBackToList = () => {
    this.setState({ viewMode: 'list', editingRecord: null })
  }

  // 提交表单
  handleSubmitForm = async () => {
    try {
      const values = await this.formRef.current?.validateFields()
      const { editingRecord } = this.state

      // 构建请求数据
      const requestData = {
        storage_name: values.name,
        endpoint: values.endpoint,
        bucket: values.bucket,
        region: values.region || 'us-east-1',
        access_key: values.accessKey,
        secret_key: values.secretKey,
        is_default: values.isDefault || false,
      }

      this.setState({ submitting: true })

      let res
      if (editingRecord) {
        res = await updateStorage(editingRecord.id, requestData)
      } else {
        res = await createStorage(requestData)
      }

      if (res.status === 200) {
        message.success(editingRecord ? '保存成功' : '添加成功')
        this.handleBackToList()
        this.fetchStorageList()
      } else {
        message.error(res.data?.message || (editingRecord ? '保存失败' : '添加失败'))
      }
    } catch (error) {
      if (error.errorFields) {
        // 表单验证错误
        return
      }
      message.error('操作失败')
      console.error(error)
    } finally {
      this.setState({ submitting: false })
    }
  }

  // 渲染列表视图
  renderListView = () => {
    const { dataSource, loading, testingId } = this.state

    const columns = [
      {
        title: '存储名称',
        dataIndex: 'name',
        key: 'name',
      },
      {
        title: 'Endpoint',
        dataIndex: 'endpoint',
        key: 'endpoint',
        ellipsis: true,
      },
      {
        title: 'Bucket',
        dataIndex: 'bucket',
        key: 'bucket',
      },
      {
        title: '默认',
        dataIndex: 'isDefault',
        key: 'isDefault',
        render: (isDefault) => (isDefault ? <Tag color="blue">默认</Tag> : null),
      },
      {
        title: '操作',
        key: 'action',
        render: (_, record) => (
          <Space size="middle">
            <Tooltip title="测试连接">
              {testingId === record.id ? (
                <LoadingOutlined className={styles.actionIcon} />
              ) : (
                <CheckCircleOutlined
                  className={styles.actionIcon}
                  onClick={() => this.handleTestConnection(record)}
                />
              )}
            </Tooltip>
            {record.isSystem ? (
              <Tooltip title="系统存储不可编辑">
                <EditOutlined className={styles.disabledIcon} />
              </Tooltip>
            ) : (
              <Tooltip title="编辑">
                <EditOutlined
                  className={styles.actionIcon}
                  onClick={() => this.handleEdit(record)}
                />
              </Tooltip>
            )}
            {record.isSystem ? (
              <Tooltip title="系统存储不可删除">
                <DeleteOutlined className={styles.disabledIcon} />
              </Tooltip>
            ) : (
              <Popconfirm
                title="确定要删除此存储配置吗？"
                onConfirm={() => this.handleDelete(record)}
                okText="确定"
                cancelText="取消"
              >
                <Tooltip title="删除">
                  <DeleteOutlined className={styles.deleteIcon} />
                </Tooltip>
              </Popconfirm>
            )}
          </Space>
        ),
      },
    ]

    return (
      <Spin spinning={loading}>
        <div className={styles.toolbar}>
          <Button type="primary" icon={<PlusOutlined />} onClick={this.handleShowAddForm}>
            添加 S3 配置
          </Button>
        </div>
        <Table
          columns={columns}
          dataSource={dataSource}
          rowKey="id"
          pagination={false}
        />
      </Spin>
    )
  }

  // 渲染表单视图
  renderFormView = () => {

    return (
      <Form ref={this.formRef} layout="vertical">
        <Row gutter={24}>
          <Col span={12}>
            <Form.Item
              label="存储名称"
              name="name"
              rules={[{ required: true, message: '请输入存储名称' }]}
            >
              <Input placeholder="例如：阿里云 OSS" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item
              label="Endpoint"
              name="endpoint"
              rules={[{ required: true, message: '请输入 Endpoint' }]}
            >
              <Input placeholder="例如：https://oss-cn-hangzhou.aliyuncs.com" />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={24}>
          <Col span={12}>
            <Form.Item
              label="Bucket"
              name="bucket"
              rules={[{ required: true, message: '请输入 Bucket' }]}
            >
              <Input placeholder="例如：rainbond-backup" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item label="Region" name="region">
              <Input placeholder="例如：cn-hangzhou（默认 us-east-1）" />
            </Form.Item>
          </Col>
        </Row>
        <Row gutter={24}>
          <Col span={12}>
            <Form.Item
              label="AccessKey"
              name="accessKey"
              rules={[{ required: true, message: '请输入 AccessKey' }]}
            >
              <Input placeholder="输入 AccessKey" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item
              label="SecretKey"
              name="secretKey"
              rules={[{ required: true, message: '请输入 SecretKey' }]}
            >
              <Input.Password placeholder="输入 SecretKey" />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item name="isDefault" valuePropName="checked">
          <Checkbox>设为默认存储</Checkbox>
        </Form.Item>
      </Form>
    )
  }

  render() {
    const { open, onCancel } = this.props
    const { viewMode, editingRecord, submitting } = this.state

    const isFormView = viewMode === 'form'

    return (
      <Modal
        title={
          <span>
            <DatabaseOutlined /> S3 存储管理
          </span>
        }
        open={open}
        onCancel={onCancel}
        closable={false}
        width={800}
        footer={
          isFormView ? (
            <Space>
              <Button onClick={this.handleBackToList} disabled={submitting}>取消</Button>
              <Button type="primary" onClick={this.handleSubmitForm} loading={submitting}>
                {editingRecord ? '保存配置' : '添加配置'}
              </Button>
            </Space>
          ) : (
            <Button onClick={onCancel}>关闭</Button>
          )
        }
      >
        {isFormView ? this.renderFormView() : this.renderListView()}
      </Modal>
    )
  }
}
