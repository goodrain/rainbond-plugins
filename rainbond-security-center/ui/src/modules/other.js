import React, { Component } from 'react'
import PluginShell from '../components/PluginShell'
import ComponentSecurityReport from '../pages/component'

export default class Other extends Component {
  render() {
    return (
      <PluginShell {...this.props}>
        <ComponentSecurityReport {...this.props} />
      </PluginShell>
    )
  }
}
