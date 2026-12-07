import React, { PureComponent } from 'react';
import { Alert, Button, Collapse, Table, Tag } from 'antd';
import { t } from '../../utils/intl';
import { formatResourceSize } from './model';
import styles from './index.less';

export default class TaskResult extends PureComponent {
  render() {
    const { task, disabled, verifying, readOnly, onVerify, onResume } = this.props;
    if (!task) return null;
    const running = ['queued', 'running'].includes(task.cleanupState);
    const failed = task.cleanupState === 'failed' || ['failed', 'partial', 'needs_verification'].includes(task.state);
    const succeeded = task.cleanupState === 'succeeded' || (!task.cleanupState && task.state === 'succeeded');
    const gc = task.gc;
    const reclaimed = gc && gc.state === 'finished' && gc.outcome === 'succeeded' && gc.before && gc.after
      ? Math.max(0, gc.after.available_bytes - gc.before.available_bytes) : null;
    const summary = t('cleanupSummary', { count: task.count, failed: task.items.filter(item => item.state === 'failed' || item.state === 'unknown').length });
    return <section className={styles.storageObservation} aria-label={t('cleanupSucceeded')} aria-busy={running || verifying}>
      <Alert type={running ? 'info' : failed ? 'warning' : succeeded ? 'success' : 'info'} showIcon
        message={t(running ? 'cleanupReclaiming' : failed ? 'cleanupFailed' : succeeded ? 'cleanupSucceeded' : 'task_needs_verification')}
        description={<span>{summary} · {reclaimed !== null ? t('cleanupRegistryReclaimed', { size: formatResourceSize(reclaimed) }) : task.reclaimedSize !== null ? t('taskReclaimed', { size: formatResourceSize(task.reclaimedSize * 1024 ** 3) }) : t('cleanupSpaceUnmeasured')}</span>}
        action={task.canResume && !readOnly ? <Button disabled={disabled} onClick={onResume}>{t('cleanupRetry')}</Button> : undefined} />
      <Collapse ghost items={[{ key: 'details', label: t('cleanupDetails'), children: <React.Fragment>
      <p>{t('taskLogicalResult', { count: task.count, size: formatResourceSize(task.logicalSize * 1024 ** 3) })}</p>
      {task.cleanupError && <Alert type="warning" message={task.cleanupError} />}
      <Button disabled={disabled} loading={verifying} onClick={onVerify}>{t('verifyTaskAction')}</Button>
      <Collapse ghost items={[{ key: 'receipts', label: t('taskItemResults'), children: <Table size="small" rowKey="resourceId" dataSource={task.items} pagination={false} scroll={{ x: 500 }} columns={[
        { title: t('name'), key: 'name', render: (_, item) => item.name || item.resourceId },
        { title: t('status'), key: 'state', width: 160, render: (_, item) => <Tag color={item.state === 'deleted' ? 'green' : item.state === 'failed' ? 'red' : 'orange'}>{t(task.metadataOnly && item.state === 'deleted' ? 'item_recordRemoved' : `item_${item.state}`)}</Tag> }
      ]} /> }]} />
      <p>{t('verifyTaskHint')}</p>
      {task.canResume && !readOnly && <p>{t('resumeTaskHint')}</p>}
      {task.verification && <React.Fragment>
        <p>{t('verificationTime')} · {new Date(task.verification.finishedAt).toLocaleString()}</p>
        <Table size="small" rowKey="resourceId" dataSource={task.verification.items || []} pagination={false} scroll={{ x: 500 }} columns={[
          { title: t('name'), key: 'name', render: (_, item) => item.name || item.resourceId },
          { title: t('verificationCurrentState'), key: 'state', width: 160, render: (_, item) => t(`verification_${item.state}`) }
        ]} />
        <p>{t('verificationAbsenceNote')}</p>
      </React.Fragment>}
      </React.Fragment> }]} />
    </section>;
  }
}
