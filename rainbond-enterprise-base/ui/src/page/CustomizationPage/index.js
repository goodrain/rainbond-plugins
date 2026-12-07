import React, { Component } from 'react'
import { Form, Input, Switch, Button, notification, Card } from 'antd';
import WithModifiedProps from '../../components/withModifiedProps'
import UploadForm from '../../components/UploadForm'
import styles from './index.less';

class index extends Component {
  constructor(props) {
    super(props);
    this.formRef = React.createRef();
    this.state = {
    }
  }
  componentDidMount() {

  }

  /**
   * convertCustomFieldsArrayToObject
   * - 将后端返回的 custom_fields 数组转换为对象格式，便于表单使用
   * - 格式: [{key: "xxx", value: "xxx", type: "xxx"}] => {xxx: "xxx"}
   */
  convertCustomFieldsArrayToObject = (customFieldsArray) => {
    if (!Array.isArray(customFieldsArray)) return {};
    const obj = {};
    customFieldsArray.forEach(field => {
      if (field.key) {
        obj[field.key] = field.value || '';
      }
    });
    return obj;
  };

  /**
   * convertCustomFieldsObjectToArray
   * - 将表单的 custom_fields 对象转换为后端需要的数组格式
   * - 格式: {xxx: "xxx"} => [{key: "xxx", value: "xxx", type: "string"}]
   */
  convertCustomFieldsObjectToArray = (customFieldsObj) => {
    if (!customFieldsObj || typeof customFieldsObj !== 'object') return [];

    const fieldTypeMap = {
      'login_slogan': 'string',
      'login_title': 'string',
      'service_agreement_url': 'string',
      'privacy_policy_url': 'string',
      'show_app_market': 'bool',
      'show_ai_assistant': 'bool',
      'customer_service_qrcode': 'string'
    };

    const array = [];
    Object.keys(customFieldsObj).forEach(key => {
      const value = customFieldsObj[key];
      // 跳过空值（除了布尔类型）
      if (value === undefined || value === null) return;

      // 处理布尔值
      let finalValue = value;
      if (typeof value === 'boolean') {
        finalValue = value ? 'true' : 'false';
      } else if (value === '') {
        // 空字符串也保留
        finalValue = '';
      } else {
        finalValue = String(value);
      }

      array.push({
        key: key,
        value: finalValue,
        type: fieldTypeMap[key] || 'string'
      });
    });

    return array;
  };
  /**
 * onOk
 * - 表单提交处理方法。验证表单字段，处理上传文件的URL，并调用更新企业基本信息的方法。
 */
  onOk = async () => {
    try {
      const values = await this.formRef.current.validateFields();
      if (
        values.logo &&
        values.logo.fileList &&
        values.logo.fileList.length > 0
      ) {
        const fileUrl = this.handleFileUrl(values.logo.fileList[values.logo.fileList.length - 1]);
        if (fileUrl) {
          values.logo = fileUrl;
        }
      } else {
        values.logo = '';
      }
      if (
        values.favicon &&
        values.favicon.fileList &&
        values.favicon.fileList.length > 0
      ) {
        const fileUrl = this.handleFileUrl(values.favicon.fileList[values.favicon.fileList.length - 1]);
        if (fileUrl) {
          values.favicon = fileUrl;
        }
      } else {
        values.favicon = '';
      }

      if (
        values.login_image &&
        values.login_image.fileList &&
        values.login_image.fileList.length > 0
      ) {
        const fileUrl = this.handleFileUrl(values.login_image.fileList[values.login_image.fileList.length - 1]);
        if (fileUrl) {
          values.login_image = fileUrl;
        }
      } else {
        values.login_image = '';
      }

      // 处理 custom_fields 中的客服微信二维码上传
      if (values.custom_fields) {
        if (
          values.custom_fields.customer_service_qrcode &&
          values.custom_fields.customer_service_qrcode.fileList &&
          values.custom_fields.customer_service_qrcode.fileList.length > 0
        ) {
          const fileUrl = this.handleFileUrl(
            values.custom_fields.customer_service_qrcode.fileList[
              values.custom_fields.customer_service_qrcode.fileList.length - 1
            ]
          );
          if (fileUrl) {
            values.custom_fields.customer_service_qrcode = fileUrl;
          }
        } else {
          // 如果没有上传新文件，保留原有值或设为空
          values.custom_fields.customer_service_qrcode = values.custom_fields.customer_service_qrcode || '';
        }

        // 将 custom_fields 对象转换为后端需要的数组格式
        values.custom_fields = this.convertCustomFieldsObjectToArray(values.custom_fields);
      }

      this.handelIsOpenBasicInformation(values);
    } catch (errorInfo) {
      console.log('Failed:', errorInfo);
    }
  };

  /**
   * handleFileUrl
   * - 提取文件信息中的文件 URL。
   */
  handleFileUrl = (fileInfo) => {
    return (
      fileInfo.response &&
      fileInfo.response.code === 200 &&
      fileInfo.response.data.bean &&
      fileInfo.response.data.bean.file_url
    );
  };

  /**
   * fetchEnterpriseInfo
   * - 获取企业信息方法。向后端请求当前企业的信息数据。
   */
  fetchEnterpriseInfo = () => {
    const { dispatch, componentData } = this.props
    dispatch && dispatch({
      type: 'global/fetchEnterpriseInfo',
      payload: {
        enterprise_id: componentData.eid
      }
    });
  };

  /**
   * handelIsOpenBasicInformation
   * - 更新企业基本信息方法。发送更新请求到后端，并处理回调更新页面及通知消息。
   */
  handelIsOpenBasicInformation = (value) => {
    const { dispatch, formatMessage, baseInfo, componentData } = this.props
    dispatch && dispatch({
      type: 'global/putBasicInformation',
      payload: {
        ...value,
        enterprise_id: componentData.eid
      },
      callback: () => {
        notification.success({ message: formatMessage({ id: 'enterpriseSetting.individuation.save.success' }) });
        this.fetchEnterpriseInfo();
        // 初始化 获取RainbondInfo信息
        this.props.dispatch({
          type: 'global/fetchRainbondInfo',
          callback: info => {
            if (info) {
              const fetchFavicon = info.disable_logo
                ? info.favicon.value
                : baseInfo?.rainbondUtil.fetchFavicon(info);
              const link =
                document.querySelector("link[rel*='icon']") ||
                document.createElement('link');
              link.type = 'image/x-icon';
              link.rel = 'shortcut icon';
              link.href = fetchFavicon;
              document.getElementsByTagName('head')[0].appendChild(link);
            }
          }
        });
      }
    });
  };

  render() {
    const {
      formatMessage,
      baseInfo,
      componentData
    } = this.props;
    const formItemLayout = {
      labelCol: {
        xs: { span: 24 },
        sm: { span: 7 }
      },
      wrapperCol: {
        xs: { span: 24 },
        sm: { span: 17 }
      }
    };
    const tailFormItemLayout = {
      wrapperCol: {
        xs: {
          span: 24,
          offset: 0,
        },
        sm: {
          span: 24,
          offset: 7,
        },
      },
    };
    const parameters = {
      formItemLayout,
      data: componentData?.data
    };
    console.log(parameters.data, 'rainbondInfo')
    return (
      <div className={styles.settingStyle}>
        <Card
          title={formatMessage({ id: 'enterpriseSetting.individuation.title1' })}
          bordered={false}

        >
          <Form
            ref={this.formRef}
            style={{ width: '500px' }}
            layout="vertical"
          >
            <Form.Item
              {...formItemLayout}
              label={formatMessage({ id: 'enterpriseSetting.basicsSetting.basicInformation.form.label.title' })}
              name="title"
              initialValue={componentData.data.title || ''}
              rules={[
                {
                  required: true,
                  message: formatMessage({ id: 'placeholder.oauth.title' })
                },
                {
                  max: 64,
                  message: formatMessage({ id: 'placeholder.appShare.max64' })
                }
              ]}
            >
              <Input placeholder={formatMessage({ id: 'placeholder.oauth.title' })} />
            </Form.Item>

            <Form.Item
              {...formItemLayout}
              label={formatMessage({ id: 'enterpriseSetting.basicsSetting.basicInformation.form.label.enterprise_alias' })}
              name="enterprise_alias"
              initialValue={componentData.data.enterprise_alias || ''}
              rules={[
                {
                  required: true,
                  message: formatMessage({ id: 'placeholder.oauth.enterprise_alias' })
                },
                {
                  max: 64,
                  message: formatMessage({ id: 'placeholder.appShare.max64' })
                }
              ]}
            >
              <Input placeholder={formatMessage({ id: 'placeholder.oauth.enterprise_alias' })} />
            </Form.Item>

            <Form.Item
              {...formItemLayout}
              label={formatMessage({ id: 'enterpriseSetting.basicsSetting.basicInformation.form.label.doc_url' })}
              name="doc_url"
              initialValue={componentData?.data.doc_url || ''}
              rules={[
                {
                  max: 255,
                  message: formatMessage({ id: 'placeholder.max255' })
                }
              ]}
            >
              <Input placeholder={formatMessage({ id: 'placeholder.oauth.doc_url' })} />
            </Form.Item>

            <Form.Item
              {...formItemLayout}
              label={formatMessage({ id: 'teamAdd.create.code.demo' })}
              name="enable_official_demo"
              valuePropName="checked"
            >
              <Switch defaultChecked={componentData?.data.officialDemo || false} />
            </Form.Item>

            <Form.Item
              {...formItemLayout}
              label={formatMessage({ id: 'enterpriseSetting.basicsSetting.basicInformation.form.label.cluster_security_limit' })}
              name="security_restrictions"
              valuePropName="checked"
            >
              <Switch defaultChecked={componentData?.data.showSecurityRestrictions || false} />
            </Form.Item>

            {/* 设置 Footer 内容 */}
            <Form.Item {...formItemLayout} label="Footer" name="footer" initialValue={componentData?.data.footer || ''} rules={[
              {
                max: 255,
                message: formatMessage({ id: 'placeholder.max255' })
              }
            ]}>
              <Input placeholder={formatMessage({ id: 'enterpriseSetting.individuation.footer.placeholder' })} />
            </Form.Item>

            {/* LOGO */}
            <UploadForm
              {...parameters}
              baseInfo={baseInfo}
              name="logo"
              label={formatMessage({ id: 'enterpriseSetting.basicsSetting.basicInformation.form.label.logo' })}
              extra={formatMessage({ id: 'placeholder.oauth.logo' })}
              initialValue={componentData?.data.logo || ''}
              required={false}
              imgstyle={{ width: '80px', height: '40px' }}
            />

            {/* 网页图标 */}
            <UploadForm
              {...parameters}
              baseInfo={baseInfo}
              name="favicon"
              label={formatMessage({ id: 'enterpriseSetting.basicsSetting.basicInformation.form.label.favicon' })}
              extra={formatMessage({ id: 'placeholder.oauth.favicon' })}
              initialValue={componentData?.data.favicon || ''}
              required={false}
              imgstyle={{ width: '33px', maxHeight: '33px' }}
            />

            {/* 登录页背景图 */}
            <UploadForm
              {...parameters}
              name="login_image"
              baseInfo={baseInfo}
              label={formatMessage({ id: 'enterpriseSetting.individuation.loginImage' })}
              extra={"请上传200px ✖️ 200px的图片"}
              initialValue={componentData?.data.login_image || ''}
              required={false}
              imgstyle={{ width: '60px', maxHeight: '60px' }}
            />

            {/* 登录页左侧Slogan */}
            <Form.Item
              {...formItemLayout}
              label="登录页左侧Slogan"
              name={['custom_fields', 'login_slogan']}
              initialValue={componentData?.data.rainbondInfo?.login_slogan?.value || ''}
              rules={[
                {
                  max: 255,
                  message: formatMessage({ id: 'placeholder.max255' })
                }
              ]}
            >
              <Input placeholder="请输入登录页左侧Slogan" />
            </Form.Item>

            {/* 登录页标题 */}
            <Form.Item
              {...formItemLayout}
              label="登录页标题"
              name={['custom_fields', 'login_title']}
              initialValue={componentData?.data.rainbondInfo?.login_title?.value || ''}
              rules={[
                {
                  max: 64,
                  message: formatMessage({ id: 'placeholder.appShare.max64' })
                }
              ]}
            >
              <Input placeholder="请输入登录页标题" />
            </Form.Item>

            {/* 服务协议链接 */}
            <Form.Item
              {...formItemLayout}
              label="服务协议链接"
              name={['custom_fields', 'service_agreement_url']}
              initialValue={componentData?.data.rainbondInfo?.service_agreement_url?.value || ''}
              rules={[
                {
                  type: 'url',
                  message: '请输入有效的URL地址'
                },
                {
                  max: 255,
                  message: formatMessage({ id: 'placeholder.max255' })
                }
              ]}
            >
              <Input placeholder="请输入服务协议链接" />
            </Form.Item>

            {/* 隐私条款链接 */}
            <Form.Item
              {...formItemLayout}
              label="隐私条款链接"
              name={['custom_fields', 'privacy_policy_url']}
              initialValue={componentData?.data.rainbondInfo?.privacy_policy_url?.value || ''}
              rules={[
                {
                  type: 'url',
                  message: '请输入有效的URL地址'
                },
                {
                  max: 255,
                  message: formatMessage({ id: 'placeholder.max255' })
                }
              ]}
            >
              <Input placeholder="请输入隐私条款链接" />
            </Form.Item>

            {/* 头部应用市场是否展示 */}
            <Form.Item
              {...formItemLayout}
              label="头部应用市场"
              name={['custom_fields', 'show_app_market']}
              valuePropName="checked"
            >
              <Switch defaultChecked={componentData?.data.rainbondInfo?.show_app_market?.enable || false} />
            </Form.Item>

            {/* AI助手是否展示 */}
            <Form.Item
              {...formItemLayout}
              label="AI助手"
              name={['custom_fields', 'show_ai_assistant']}
              valuePropName="checked"
              initialValue={
                componentData?.data.rainbondInfo?.show_ai_assistant
                  ? componentData.data.rainbondInfo.show_ai_assistant.enable !== false
                  : true
              }
            >
              <Switch />
            </Form.Item>

            {/* 客服微信二维码 */}
            <UploadForm
              {...parameters}
              name={['custom_fields', 'customer_service_qrcode']}
              baseInfo={baseInfo}
              label="客服微信二维码"
              extra="请上传客服微信二维码图片"
              initialValue={componentData?.data.rainbondInfo?.customer_service_qrcode?.value || ''}
              required={false}
              imgstyle={{ width: '40px', maxHeight: '40px' }}
            />

            <Form.Item {...tailFormItemLayout}>
              <Button type="primary" onClick={this.onOk}>
                {formatMessage({ id: 'enterpriseSetting.individuation.btn.submit' })}
              </Button>
            </Form.Item>
          </Form>
        </Card>
      </div>
    )
  }
}
export default WithModifiedProps(index)
