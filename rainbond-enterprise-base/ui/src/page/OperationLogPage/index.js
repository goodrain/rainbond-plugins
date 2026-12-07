import React, { Component } from 'react'
import Logs from '@/components/Logs'
export default class index extends Component {
  constructor(props) {
    super(props);
  }
  render() {
    return (
      <div>
        <Logs {...this.props} views="enterprise" />
      </div>
    )
  }
}
