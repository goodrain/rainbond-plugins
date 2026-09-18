import React from 'react'
import { Button, Form, Input, InputNumber, Modal, Radio, Select } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'

const QuotaModal = ({
  formRef,
  open,
  currentQuota,
  loading,
  gpuTypes,
  onSave,
  onClose,
  onDelete
}) => (
  <Modal
    title={currentQuota?.id === 0 ? '创建配额' : '设置配额'}
    open={open}
    onOk={onSave}
    onCancel={onClose}
    confirmLoading={loading}
    width={600}
    footer={
      <>
        {currentQuota?.id !== 0 && (
          <Button
            danger
            icon={<DeleteOutlined />}
            onClick={() => onDelete(currentQuota)}
            style={{ float: 'left' }}
          >
            重置
          </Button>
        )}
        <Button onClick={onClose}>取消</Button>
        <Button type="primary" loading={loading} onClick={onSave}>
          保存
        </Button>
      </>
    }
  >
    <Form
      ref={formRef}
      initialValues={{
        resource_type:
          gpuTypes.length > 0 ? gpuTypes[0].resource_name : undefined,
        memory_limit: 0,
        description: '',
        enabled: true
      }}
      layout="vertical"
    >
      <Form.Item
        label="GPU 类型"
        name="resource_type"
        rules={[{ required: true, message: '请选择 GPU 类型' }]}
      >
        <Select placeholder="请选择 GPU 类型">
          {gpuTypes.map((gpuType) => (
            <Select.Option
              key={gpuType.resource_name}
              value={gpuType.resource_name}
            >
              {gpuType.display_name || gpuType.resource_name}
            </Select.Option>
          ))}
        </Select>
      </Form.Item>
      <Form.Item
        label="显存上限"
        name="memory_limit"
        rules={[{ required: true, message: '请输入显存上限' }]}
      >
        <InputNumber
          min={0}
          precision={0}
          addonAfter="GB"
          style={{ width: '100%' }}
        />
      </Form.Item>
      <Form.Item label="描述" name="description">
        <Input.TextArea rows={3} placeholder="请输入配额说明" />
      </Form.Item>
      <Form.Item label="状态" name="enabled">
        <Radio.Group>
          <Radio value>启用</Radio>
          <Radio value={false}>停用</Radio>
        </Radio.Group>
      </Form.Item>
    </Form>
  </Modal>
)

export default QuotaModal
