import React, { Component } from 'react'
import styles from './index.less'

export default class index extends Component {
  constructor(props) {
    super(props)
    this.state = {
      activeKey: 'orderManagement',
    }
    this.iframeRef = React.createRef()
  }

  componentDidMount() {
    this.injectStyles()
  }

  injectStyles = () => {
    const iframe = this.iframeRef.current
    if (!iframe) return

    // 初始隐藏 iframe，避免闪烁
    iframe.style.opacity = '0'
    iframe.style.transition = 'opacity 0.3s ease'

    iframe.onload = () => {
      try {
        const iframeDoc = iframe.contentDocument || iframe.contentWindow.document
        const style = iframeDoc.createElement('style')
        style.textContent = `
          /* 隐藏指定路径的 nav div */
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:first-child > nav > div:first-child > nav > div > div,
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:first-child > nav > div:nth-child(2) > div:first-child,
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:first-child > nav > div:nth-child(2) > div:nth-child(2),
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:first-child > nav > div:nth-child(2) > div:nth-child(5),
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:first-child > nav > div:nth-child(2) > div:nth-child(6) > div > div,
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:nth-child(2) > div > div:nth-child(2) > div > div > div:first-child > div > div:first-child > div > div > div > div:first-child > div > div:first-child > div > em,
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:nth-child(2) > div > div:nth-child(2) > div > div > div:first-child > div > div:first-child > div > div > div > div:first-child > div > div:nth-child(2) > div:first-child > button,
          body > div:first-child > div > div:first-child > div > div > main > div:nth-child(2) > div > div > div:first-child > div > div:nth-child(2) > div > div:nth-child(2) > div > div > div:first-child > div > div:first-child > div > div > div > div:nth-child(2) > div,
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:nth-child(2) > div > div:nth-child(2) > div > div > div:first-child > div > div:nth-child(2),
          .query-editor-row > div:first-child > div:first-child,
          #pageContent > div:nth-child(2) > div > div > div:first-child > div > div:nth-child(2) > div > div:first-child {
            display: none !important;
          }
        `
        iframeDoc.head.appendChild(style)
        // 注入样式后显示 iframe
        iframe.style.opacity = '1'
      } catch (e) {
        console.warn('无法注入样式到 iframe，可能存在跨域限制:', e)
        // 即使注入失败也显示 iframe
        iframe.style.opacity = '1'
      }
    }
  }

  getIframeUrl = () => {
    const { protocol, hostname, port } = window.location
    const baseUrl = port ? `${protocol}//${hostname}:${port}` : `${protocol}//${hostname}`
    const path = '/console/regions/rainbond/proxy/plugins/rainbond-enterprise-logs/explore'
    const params = '?orgId=1&kiosk&left=%7B%22datasource%22:%22P8E80F9AEF21F6940%22,%22queries%22:%5B%7B%22refId%22:%22A%22,%22datasource%22:%7B%22type%22:%22loki%22,%22uid%22:%22P8E80F9AEF21F6940%22%7D%7D%5D,%22range%22:%7B%22from%22:%22now-1h%22,%22to%22:%22now%22%7D%7D'
    return `${baseUrl}${path}${params}`
  }

  render() {
    return (
      <div className={styles.container}>
        <iframe
          ref={this.iframeRef}
          src={this.getIframeUrl()}
          className={styles.iframe}
          title="Explore"
          frameBorder="0"
          allowFullScreen
        />
      </div>
    )
  }
}
