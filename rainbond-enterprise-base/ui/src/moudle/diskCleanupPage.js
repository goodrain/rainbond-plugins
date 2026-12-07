import React, { PureComponent } from 'react'
import { ConfigProvider } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import enUS from 'antd/locale/en_US'
import Content from '../diskCleanup/pages/content'
import { configureLocale } from '../diskCleanup/utils/intl'
import { configureTransport } from '../diskCleanup/utils/request'
import { configureBackendPlugin } from '../diskCleanup/api'

export default class DiskCleanupPage extends PureComponent {
  render() {
    const info = this.props.baseInfo || {}
    const english = (info.currentLocale || 'zh').startsWith('en')
    configureLocale(english ? 'en' : 'zh')
    configureTransport(info.token)
    configureBackendPlugin(this.props.plugins?.name || 'rainbond-enterprise-base')
    const currentUser = this.props.reduxInfo?.user?.currentUser || info.currentUser || {}
    const baseInfo = {
      ...info,
      enterprise_id: info.enterprise_id || currentUser.enterprise_id,
      region_name: this.props.componentData?.regionName || info.region_name
    }
    return <ConfigProvider prefixCls="cleanup-ant" iconPrefixCls="cleanup-icon" locale={english ? enUS : zhCN}
      theme={{ token: { colorPrimary: info.colorPrimary || '#155aef', colorText: '#495464', borderRadius: 6 } }}>
      <div style={{ '--cleanup-primary': info.colorPrimary || '#155aef' }}>
        <Content {...this.props} baseInfo={baseInfo} />
      </div>
    </ConfigProvider>
  }
}
