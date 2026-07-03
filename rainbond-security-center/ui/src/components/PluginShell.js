import React, { Component } from 'react'
import { ConfigProvider, notification } from 'antd'
import intl from 'react-intl-universal'
import dayjs from 'dayjs'
import enUS from 'antd/locale/en_US'
import zhCN from 'antd/locale/zh_CN'
import 'dayjs/locale/zh-cn'

const locales = {
  en: require('../locales/en-US.json'),
  zh: require('../locales/zh-CN.json')
}

export default class PluginShell extends Component {
  constructor(props) {
    super(props)
    const { baseInfo = {} } = props
    this.state = {
      colorPrimary: baseInfo.colorPrimary || '#1677ff',
      currentLocale: baseInfo.currentLocale || 'zh',
      initDone: false,
      antdLocale: zhCN
    }
  }

  componentDidMount() {
    this.loadLocales()
    notification.config({
      className: 'security-center-notification',
      style: { marginBottom: 0 }
    })
  }

  loadLocales = () => {
    const { currentLocale } = this.state
    const isZh = currentLocale === 'zh'
    this.setState({
      antdLocale: isZh ? zhCN : enUS
    })
    dayjs.locale(isZh ? 'zh-cn' : 'en')
    intl.init({
      currentLocale,
      locales
    }).then(() => {
      this.setState({ initDone: true })
    })
  }

  render() {
    const { colorPrimary, antdLocale, initDone } = this.state
    const { children } = this.props

    return (
      <ConfigProvider
        theme={{
          token: {
            colorPrimary,
            borderRadius: 6
          }
        }}
        locale={antdLocale}
        prefixCls="rbd-security-ant"
      >
        {initDone && children}
      </ConfigProvider>
    )
  }
}
