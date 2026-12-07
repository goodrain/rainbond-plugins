import React, { Component } from 'react'
import { Form, InputNumber, Button, Card, notification, Row, Col } from 'antd'

export default class index extends Component {
  constructor(props) {
    super(props)
    this.state = {
      CPU: 0,
      MEMORY: 0,
      loading: true
    }
  }
  componentDidMount() {
    this.getOverMark()
  }
  getOverMark = () => {
    const { dispatch } = this.props
    dispatch && dispatch({
      type: 'global/fetchOverScore',
      callback: data => {
        if (Object.keys(data.bean.over_score_rate).length > 0) {
          this.setState({
            CPU: data.bean.over_score_rate.CPU * 100 || 1,
            MEMORY: data.bean.over_score_rate.MEMORY * 100 || 1,
            loading: false
          })
        }
      },
      handleError: () => {
        this.setState({
          loading: false
        }, () => {
          notification.error({
            message: '获取超分配置失败',
            description: '请稍后再试',
          })
        })
      }
    });
  }
  onFinish = (values) => {
    const { dispatch } = this.props
    const { CPU, MEMORY } = values
    const over_score_rate = JSON.stringify({
      CPU: CPU / 100,
      MEMORY: MEMORY / 100
    })
    dispatch && dispatch({
      type: 'global/updateOverScore',
      payload: {
        over_score_rate: over_score_rate
      },
      callback: data => {
        if (data) {
          notification.success({
            message: '保存成功',
            description: '超分配置已保存'
          })
        }
      },
      handleError: () => {
        notification.error({
          message: '保存失败',
          description: '请稍后再试'
        })
      }
    })
  }
  render() {
    return (
      <Card title="超分配置" loading={this.state.loading}>
        <Form
          name="overmark_form"
          layout="vertical"
          onFinish={this.onFinish}
        >
          <Row>
            <Col span={12}>
              <Form.Item
                label="CPU 超分比例"
                name="CPU"
                initialValue={this.state.CPU}
                rules={[
                  { required: true, message: '请输入CPU超分比例' },
                  { type: 'number', min: 1, max: 100, message: '值必须在1到100之间' }
                ]}
              >
                <InputNumber min={1} max={100} addonAfter="%" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item
                label="内存超分比例"
                name="MEMORY"
                initialValue={this.state.MEMORY}
                rules={[
                  { required: true, message: '请输入内存超分比例' },
                  { type: 'number', min: 1, max: 100, message: '值必须在1到100之间' }
                ]}
              >
                <InputNumber min={1} max={100} addonAfter="%" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item>
            <Button type="primary" htmlType="submit">
              保存
            </Button>
          </Form.Item>
        </Form>
      </Card>
    )
  }

}
