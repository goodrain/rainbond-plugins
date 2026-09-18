import React from 'react'
import { Card, Col, Row, Statistic } from 'antd'
import styles from '../index.less'
import OverviewIcon from './OverviewIcon'

const getRate = (value, total) =>
  total ? Math.round((value / total) * 100) : 0

const GpuOverview = ({ overview }) => {
  const vgpuRate = getRate(overview.usedMemory, overview.totalMemory)
  const physicalRate = getRate(overview.actualMemory, overview.totalMemory)

  return (
    <Row gutter={[20, 20]} className={styles.overviewSection}>
      <Col xs={24} sm={12} xl={6}>
        <Card className={styles.statCard}>
          <OverviewIcon className={styles.statCardIcon} type="node" />
          <Statistic
            title="节点"
            value={overview.totalNodes}
            suffix={`/ ${overview.totalNodes}`}
          />
        </Card>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <Card className={styles.statCard}>
          <OverviewIcon className={styles.statCardIcon} type="gpu" />
          <Statistic
            title="GPU 卡"
            value={overview.totalGPUs}
            suffix={`/ ${overview.totalGPUs}`}
          />
        </Card>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <Card className={styles.statCard}>
          <OverviewIcon className={styles.statCardIcon} type="vgpu" />
          <Statistic
            title="vGPU 显存分配"
            value={overview.usedMemory}
            suffix={`/ ${overview.totalMemory} GB`}
          />
          <div className={styles.statFooter}>
            <span>分配率：{vgpuRate}%</span>
          </div>
        </Card>
      </Col>
      <Col xs={24} sm={12} xl={6}>
        <Card className={styles.statCard}>
          <OverviewIcon className={styles.statCardIcon} type="physical" />
          <Statistic
            title="物理显存占用"
            value={overview.actualMemory}
            suffix={`/ ${overview.totalMemory} GB`}
          />
          <div className={styles.statFooter}>
            <span>占用率：{physicalRate}%</span>
          </div>
        </Card>
      </Col>
    </Row>
  )
}

export default GpuOverview
