import React, { Component } from 'react';
import { Alert, Button, Spin } from 'antd';
import { buildIframeSrc, buildIframeStyle } from './iframeUrl';
import { checkAlarmSession } from './sessionContext';
import styles from './index.less';

const messages = {
  expired: 'Rainbond 登录已失效，请返回 Rainbond 登录。',
  forbidden: '当前用户无权访问此集群的告警中心。',
  unsupported: '当前平台或告警版本不支持免登录，请升级后重试。',
  unavailable: '平台认证暂不可用，请稍后重试。',
  missing: '此集群尚未安装告警中心。',
};

export default class AlarmContent extends Component {
  state = { iframeUrl: null, iframeKey: 0, authState: 'loading' };
  bindingKey = '';
  generation = 0;
  mounted = false;

  componentDidMount() {
    this.mounted = true;
    this.syncIframeUrl();
  }

  componentDidUpdate() {
    this.syncIframeUrl();
  }

  componentWillUnmount() {
    this.mounted = false;
    this.generation += 1;
  }

  getRegionID = () => {
    const region = this.props?.baseInfo?.region_name;
    if (region) return region;
    return new URLSearchParams(window.location.hash.split('?')[1] || '').get('regionName') || '';
  };

  syncIframeUrl = async (force = false) => {
    const plugins = this.props?.baseInfo?.pluginsList;
    const plugin = Array.isArray(plugins) && plugins.find((item) => item.name === 'rainbond-enterprise-alarm');
    if (!plugin) {
      const authState = Array.isArray(plugins) ? 'missing' : 'loading';
      if (this.bindingKey || this.state.authState !== authState) {
        this.bindingKey = '';
        this.generation += 1;
        this.setState({ iframeUrl: null, authState });
      }
      return;
    }
    const region = this.getRegionID();
    const app = plugin.region_app_id;
    const bindingKey = `${region}\0${app}`;
    if (!force && bindingKey === this.bindingKey) return;
    this.bindingKey = bindingKey;
    const generation = ++this.generation;
    this.setState({ iframeUrl: null, authState: 'loading' });
    const result = await checkAlarmSession(region, app);
    if (!this.mounted || generation !== this.generation) return;
    this.setState({
      authState: result.state,
      iframeUrl: result.state === 'ready'
        ? `/console/regions/${encodeURIComponent(region)}/backend/plugins/rainbond-enterprise-alarm` : null,
      iframeKey: generation,
    });
  };

  render() {
    const { iframeUrl, iframeKey, authState } = this.state;
    return (
      <div className={styles.container}>
        {authState === 'loading' ? <Spin tip="正在验证 Rainbond 登录…" /> : iframeUrl ? (
          <iframe
            key={iframeKey}
            id="alarm-workflow"
            title="告警中心"
            src={buildIframeSrc(iframeUrl, '#/alert-rules')}
            style={buildIframeStyle()}
            sandbox="allow-same-origin allow-scripts allow-popups allow-forms allow-downloads"
            scrolling="auto"
            frameBorder="no"
            marginWidth="0"
            marginHeight="0"
          />
        ) : (
          <Alert
            type={authState === 'forbidden' ? 'error' : 'warning'}
            showIcon
            message={messages[authState] || messages.unavailable}
            action={authState === 'expired'
              ? <Button href="/" target="_top">返回 Rainbond 登录</Button>
              : authState !== 'missing' && <Button onClick={() => this.syncIframeUrl(true)}>重试</Button>}
          />
        )}
      </div>
    );
  }
}
