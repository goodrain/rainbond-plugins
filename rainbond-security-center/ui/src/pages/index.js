import React, { Component } from 'react'
import PluginShell from '../components/PluginShell'
import PlatformSecurityCenter from './platform'

export default class DevApp extends Component {
  render() {
    const baseInfo = {
      colorPrimary: '#1764e8',
      currentLocale: 'zh',
      region_name: 'rainbond',
      team_name: 'zq',
      service_alias: '网关服务'
    }
    return (
      <PluginShell baseInfo={baseInfo}>
        <PlatformSecurityCenter baseInfo={baseInfo} />
      </PluginShell>
    )
  }
}
