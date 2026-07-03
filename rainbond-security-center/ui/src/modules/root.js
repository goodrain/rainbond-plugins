import React, { Component } from 'react'
import PluginShell from '../components/PluginShell'
import PlatformSecurityCenter from '../pages/platform'

export default class Root extends Component {
  render() {
    return (
      <PluginShell {...this.props}>
        <PlatformSecurityCenter {...this.props} />
      </PluginShell>
    )
  }
}
