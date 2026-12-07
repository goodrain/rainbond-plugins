import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Descriptions, Drawer, Modal, Progress, Space, Tag, Typography, Upload } from 'antd'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import { applyDatabasePackage, cancelDatabaseUpload, downloadDatabasePackage, fetchDatabaseUpdates, fetchOnlineDatabasePackage, uploadDatabasePackage } from '../../api/databaseUpdates'
import { formatDatabaseTime } from './databaseStatus'

const busyPhases = ['uploading', 'validating', 'downloading', 'applying', 'recovering']
const phaseText = { recovering: '正在恢复', idle: '等待更新', uploading: '正在上传', validating: '正在校验', ready: '等待启用', downloading: '正在下载', applying: '正在更新', succeeded: '更新成功', failed: '操作失败' }
const safeDownloadURL = value => {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : '' } catch (_) { return '' }
}
export default function DatabaseUpdates({ baseInfo, open, onClose, onUpdated, currentDatabaseStatus }) {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [progress, setProgress] = useState(0)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const sequence = useRef(0)
  const lastApplied = useRef('')
  const load = useCallback(() => {
    const id = ++sequence.current
    return fetchDatabaseUpdates(baseInfo).then(data => {
      if (id !== sequence.current) return
      setState(data); setError('')
      if (data.phase === 'succeeded' && data.applied_at !== lastApplied.current) {
        lastApplied.current = data.applied_at
        if (onUpdated) onUpdated()
      }
    }).catch(err => { if (id === sequence.current) setError(err.response?.data?.message || err.message || '漏洞库状态读取失败') })
  }, [baseInfo, onUpdated])
  useEffect(() => {
    if (!open) return undefined
    if (onUpdated) onUpdated()
    load()
    const timer = setInterval(load, 3000)
    return () => { clearInterval(timer); sequence.current += 1 }
  }, [open, load, onUpdated])
  const perform = async action => {
    setWorking(true); setError('')
    try { const next = await action(); if (next) setState(next) } catch (err) { if (err.name !== 'AbortError') setError(err.response?.data?.message || err.message || '操作失败，请重试') } finally { setWorking(false) }
  }
  const busy = working || (state && busyPhases.includes(state.phase))
  const official = safeDownloadURL(state && state.official_download_url)
  return <Drawer title="漏洞库更新" width={660} open={open} onClose={onClose} destroyOnClose={false}>
    <Space direction="vertical" size="large" style={{ width: '100%' }}>
      <Typography.Paragraph>联网时可在线获取更新包；离线时上传已下载的更新包。校验通过后，点击“更新漏洞库”启用。</Typography.Paragraph>
      {error && <Alert type="error" showIcon message={error} />}
      {state && <Descriptions column={1} bordered size="small">
        <Descriptions.Item label="当前漏洞库更新时间">{formatDatabaseTime(currentDatabaseStatus?.updated_at || state.active?.artifacts?.db?.updated_at)}</Descriptions.Item>
        <Descriptions.Item label="最近启用时间">{formatDatabaseTime(state.applied_at)}</Descriptions.Item>
        <Descriptions.Item label="更新状态"><Tag color={state.phase === 'failed' ? 'error' : state.phase === 'succeeded' ? 'success' : 'processing'}>{phaseText[state.phase] || '未知'}</Tag></Descriptions.Item>
      </Descriptions>}
      <div>
        <Typography.Title level={5}>1. 获取更新包</Typography.Title>
        <Space wrap>
          {official && <Button href={official} target="_blank" rel="noopener noreferrer" icon={<DownloadOutlined />}>官方下载更新包</Button>}
          <Button disabled={!state || busy} onClick={() => perform(() => fetchOnlineDatabasePackage(baseInfo))}>在线获取最新包</Button>
          <Button icon={<DownloadOutlined />} disabled={!state || busy || (!state.pending && !state.active)} onClick={() => perform(() => downloadDatabasePackage(baseInfo))}>下载更新包</Button>
        </Space>
        <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>可在能联网的安全中心获取并下载，再带到离线环境上传。</Typography.Paragraph>
      </div>
      <div>
        <Typography.Title level={5}>2. 上传更新包</Typography.Title>
        <Upload accept=".tar" showUploadList={false} disabled={!state || busy} beforeUpload={file => {
          if (file.size > 6 * 1024 * 1024 * 1024) { setError('更新包不能超过 6 GB'); return false }
          setProgress(0)
          perform(() => uploadDatabasePackage(baseInfo, file, setProgress))
          return false
        }}><Button icon={<UploadOutlined />} disabled={!state || busy}>选择并上传更新包</Button></Upload>
        {(working || state?.phase === 'uploading') && progress > 0 && <Progress percent={progress} />}
        {state?.phase === 'uploading' && !working && <Button type="link" onClick={() => perform(() => cancelDatabaseUpload(baseInfo))}>取消未完成的上传</Button>}
      </div>
      <div>
        <Typography.Title level={5}>3. 更新漏洞库</Typography.Title>
        {state?.pending && <Typography.Paragraph>待启用漏洞库更新时间：{formatDatabaseTime(state.pending.artifacts?.db?.updated_at)}</Typography.Paragraph>}
        <Button type="primary" disabled={!state?.pending || busy} loading={state?.phase === 'applying'} onClick={() => setConfirmOpen(true)}>更新漏洞库</Button>
      </div>
      {state?.message && <Alert type={state.phase === 'failed' ? 'error' : state.phase === 'succeeded' ? 'success' : 'info'} showIcon message={state.message} />}
    </Space>
    <Modal title="启用这份漏洞库？" open={confirmOpen} okText="更新漏洞库" cancelText="取消" confirmLoading={working}
      onCancel={() => setConfirmOpen(false)} onOk={async () => { await perform(() => applyDatabasePackage(baseInfo)); setConfirmOpen(false) }}>
      更新期间扫描服务会短暂重启。已有扫描报告会保留，后续扫描使用新库。
    </Modal>
  </Drawer>
}
