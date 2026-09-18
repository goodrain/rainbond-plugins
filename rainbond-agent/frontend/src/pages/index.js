import React, { Component } from 'react'
import { ConfigProvider, notification } from 'antd'
import enUS from 'antd/locale/en_US'
import zhCN from 'antd/locale/zh_CN'
import dayjs from 'dayjs'
import intl from 'react-intl-universal'
import 'dayjs/locale/zh-cn'
import Content from './content'

const locales = {
  en: require('../locales/en-US.json'),
  zh: require('../locales/zh-CN.json'),
}

export default class LocalApp extends Component {
  constructor(props) {
    super(props)
    this.state = {
      colorPrimary: this.props?.baseInfo?.colorPrimary || '#1677ff',
      currentLocale: this.props?.baseInfo?.currentLocale || 'zh',
      initDone: false,
      antdLocale: zhCN,
    }
  }

  componentDidMount() {
    this.loadLocales()
    notification.config({
      className: 'rainagent-ui-notification',
      style: {
        marginBottom: 0,
      },
    })
  }

  loadLocales = () => {
    const { currentLocale } = this.state
    if (currentLocale === 'zh') {
      this.setState({
        antdLocale: zhCN,
      })
      dayjs.locale('zh-cn')
    } else {
      this.setState({
        antdLocale: enUS,
      })
      dayjs.locale('en')
    }
    intl
      .init({
        currentLocale,
        locales,
      })
      .then(() => {
        this.setState({ initDone: true })
      })
  }

  render() {
    const { colorPrimary, antdLocale, initDone } = this.state
    return (
      <ConfigProvider
        theme={{
          token: {
            colorPrimary,
          },
        }}
        locale={antdLocale}
        prefixCls="rainagent-ui"
      >
        {initDone && <Content {...this.props} />}
      </ConfigProvider>
    )
  }
}
