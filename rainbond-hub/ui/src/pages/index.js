import React, { Component } from 'react'
import { ConfigProvider, notification } from 'antd'
import intl from 'react-intl-universal'
import dayjs from 'dayjs'
import enUS from 'antd/locale/en_US'
import zhCN from 'antd/locale/zh_CN'
import 'dayjs/locale/zh-cn'
import Content from './content/index'

const locales = {
  en: require('../locales/en-US.json'),
  zh: require('../locales/zh-CN.json'),
}

export default class Index extends Component {
  constructor(props) {
    super(props)
    const { baseInfo = {} } = props
    this.state = {
      colorPrimary: baseInfo.colorPrimary || '#165dff',
      currentLocale: baseInfo.currentLocale || 'zh',
      initDone: false,
      antdLocale: zhCN,
    }
  }

  componentDidMount() {
    this.loadLocales()
    notification.config({
      className: 'custom-class',
      style: {
        marginBottom: 0,
      },
    })
  }

  loadLocales = () => {
    const { currentLocale } = this.state
    if (currentLocale === 'zh') {
      dayjs.locale('zh-cn')
      this.setState({ antdLocale: zhCN })
    } else {
      dayjs.locale('en')
      this.setState({ antdLocale: enUS })
    }

    intl
      .init({
        currentLocale,
        locales,
      })
      .then(() => this.setState({ initDone: true }))
  }

  render() {
    const { colorPrimary, antdLocale, initDone } = this.state
    return (
      <ConfigProvider
        theme={{
          token: {
            colorPrimary,
            borderRadius: 16,
          },
        }}
        locale={antdLocale}
        prefixCls="rainbond-hub-ant"
      >
        {initDone && <Content {...this.props} />}
      </ConfigProvider>
    )
  }
}
