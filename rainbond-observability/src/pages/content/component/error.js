import React, { Component } from 'react'
import styles from './loading.less'
export default class error extends Component {
  render() {
      const { swidth, sheight, desc, top} = this.props
    return (
        <div className={styles.error} style={{ marginTop: top}}>
            <svg
                xmlns="http://www.w3.org/2000/svg"
                width={swidth}
                height={sheight}
                viewBox="0 0 16 16"
                className={styles.euiIcon}
                role="img"
                aria-hidden="true"
            >
                <path
                    fillRule="evenodd"
                    d="M7.59 10.059L7.35 5.18h1.3L8.4 10.06h-.81zm.394 1.901a.61.61 0 01-.448-.186.606.606 0 01-.186-.444c0-.174.062-.323.186-.446a.614.614 0 01.448-.184c.169 0 .315.06.44.182.124.122.186.27.186.448a.6.6 0 01-.189.446.607.607 0 01-.437.184zM2 14a1 1 0 01-.878-1.479l6-11a1 1 0 011.756 0l6 11A1 1 0 0114 14H2zm0-1h12L8 2 2 13z"
                >
                </path>
            </svg>
            <p>{desc}</p>
        </div>
    )
  }
}
