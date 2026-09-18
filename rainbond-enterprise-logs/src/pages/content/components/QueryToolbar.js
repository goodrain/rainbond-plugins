import React from 'react'
import { Button, DatePicker } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import styles from '../index.less'

const { RangePicker } = DatePicker

export default function QueryToolbar({
  timeRange,
  timeRangePresets,
  onTimeRangeChange,
  onStartQuery,
}) {
  return (
    <div className={styles.queryToolbar}>
      <RangePicker
        value={timeRange}
        className={styles.timeRangePicker}
        showTime
        format="YYYY-MM-DD HH:mm:ss"
        presets={timeRangePresets}
        placeholder={['开始时间', '结束时间']}
        onChange={onTimeRangeChange}
      />
      <Button
        type="primary"
        icon={<SearchOutlined />}
        className={styles.primaryActionButton}
        onClick={onStartQuery}
      >
        开始查询
      </Button>
    </div>
  )
}
