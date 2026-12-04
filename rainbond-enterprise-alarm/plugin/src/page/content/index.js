  /* global __ALARM_WEB_VERSION__ */
  import React, { Component } from 'react'
  import Cookies from 'js-cookie';
  import { buildIframeSrc, buildIframeStyle, formatIframeBaseUrl } from './iframeUrl'
  import styles from './index.less'

  export default class index extends Component {
    constructor(props) {
      super(props)
      this.state = {
        iframeUrl: null,
        iframeKey: Date.now()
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

    formatDataIframeUrl = (url) => {
      return formatIframeBaseUrl(url)
    }

    render() {
      const { iframeUrl, iframeKey } = this.state
      const domainUrl = iframeUrl && this.formatDataIframeUrl(iframeUrl)
      const iframeSrc = domainUrl && buildIframeSrc(domainUrl, '#/alert-rules', Cookies.get('token'), __ALARM_WEB_VERSION__)
      const iframeStyle = buildIframeStyle()

      return (
        <div className={styles.container}>
            {domainUrl &&
              <iframe
                key={iframeKey}
                id="alarm-workflow"
                title="告警中心"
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
      )
    }
  }
