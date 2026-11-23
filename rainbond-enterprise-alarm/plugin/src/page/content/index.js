  import React, { Component } from 'react'
  import { Menu } from 'antd';
  import Cookies from 'js-cookie';
  import { buildIframeSrc, buildIframeStyle, formatIframeBaseUrl } from './iframeUrl'
  import styles from './index.less'

  export default class index extends Component {
    constructor(props) {
      super(props)
      this.state = {
        activeKey: 'rules',
        routerKey: '#/alert-rules',
        iframeUrl: null,
        iframeKey: Date.now()
      }
      this.mapList = {
        rules: '#/alert-rules',
        cur: '#/alert-cur-events',
        mutes: '#/alert-mutes',
        his: '#/alert-his-events',
        settings: '#/help/notification-settings',
        tpls: '#/help/notification-tpls',
        data: '#/help/source',
        info: '#/account/profile/info',
        user: '#/users'
      }
    }

    componentDidMount() {
      this.syncIframeUrl()
    }

    componentDidUpdate() {
      this.syncIframeUrl()
    }

    getRegionID = () => {
      const regionFromBaseInfo = this.props?.baseInfo?.region_name
      if (regionFromBaseInfo) {
        return regionFromBaseInfo
      }
      const hash = window.location.hash
      const searchParams = new URLSearchParams(hash.split('?')[1] || '')
      return searchParams.get('regionName') || ''
    }

    getBasePath = () => {
      const pluginName = 'rainbond-enterprise-alarm'
      const regionID = this.getRegionID()
      return `/console/regions/${regionID}/backend/plugins/${pluginName}`
    }

    syncIframeUrl = () => {
      const { baseInfo: { pluginsList = [] } = {} } = this.props
      const monitorPlugin = pluginsList.find(plugin => plugin.name === 'rainbond-enterprise-alarm')
      if (!monitorPlugin) {
        return
      }

      const nextIframeUrl = this.getBasePath()
      if (nextIframeUrl && nextIframeUrl !== this.state.iframeUrl) {
        this.setState({
          iframeUrl: nextIframeUrl,
          iframeKey: Date.now()
        })
      }
    }

    handleClick = (e) => {
      const newRouterKey = this.mapList[e.key]
      this.setState({
        activeKey: e.key,
        routerKey: newRouterKey,
        iframeKey: Date.now()
      })
    }

    formatDataIframeUrl = (url) => {
      return formatIframeBaseUrl(url)
    }

    render() {
      const { activeKey, routerKey, iframeUrl, iframeKey } = this.state
      const domainUrl = iframeUrl && this.formatDataIframeUrl(iframeUrl)
      const iframeSrc = domainUrl && buildIframeSrc(domainUrl, routerKey, Cookies.get('token'))
      const iframeStyle = buildIframeStyle()

      const items = [
        { label: '告警规则', key: 'rules' },
        { label: '活跃告警', key: 'cur' },
        { label: '屏蔽规则', key: 'mutes' },
        { label: '历史告警', key: 'his' },
        { label: '通知设置', key: 'settings' },
        { label: '通知模版', key: 'tpls' },
        { label: '数据源', key: 'data' },
        { label: '联系方式', key: 'info' },
        { label: '告警用户', key: 'user' }
      ]

      return (
        <div className={styles.container}>
          <div className={styles.sidebar}>
            <div className={styles.sidebarItem}>
              <Menu
                selectedKeys={[activeKey]}
                mode="inline"
                items={items}
                onClick={this.handleClick}
              />
            </div>
          </div>
          <div className={styles.content}>
            {domainUrl &&
              <iframe
                key={iframeKey}
                id={routerKey}
                src={iframeSrc}
                style={iframeStyle}
                sandbox="allow-same-origin allow-scripts allow-popups allow-forms allow-downloads"
                scrolling="auto"
                frameBorder="no"
                border="0"
                marginWidth="0"
                marginHeight="0"
              />
            }
          </div>
        </div>
      )
    }
  }
