import React, { PureComponent } from 'react';
import { Alert, Button, Checkbox, Modal } from 'antd';
import * as api from '../../api';
import { t } from '../../utils/intl';
import { formatResourceSize, formatInodeCount, operationErrorKey } from './model';
import styles from './index.less';

const active = job => job && ['queued', 'running'].includes(job.state);
export default class GCPanel extends PureComponent {
  state = { ready: false, job: null, plan: null, acknowledged: false, busy: false, error: null };
  controller = new AbortController();
  componentDidMount() { this.load(); }
  componentWillUnmount() { this.stopped = true; this.controller.abort(); }
  update = change => { if (!this.stopped) this.setState(change, () => this.props.onBusy(this.state.busy || !!active(this.state.job))); };
  busy = value => { if (!this.stopped) { this.setState({ busy: value }, () => this.props.onBusy(value || !!active(this.state.job))); } };
  fail = error => {
    if (this.stopped) return;
    const response = error && error.response;
    this.setState({ error: t(response && response.status === 422 ? 'gcUnavailable' : response && response.status === 409 ? 'gcChanged' : operationErrorKey(error)) });
  };
  observe = async job => {
    this.update({ job });
    if (!active(job)) return;
    this.busy(true);
    try {
      const done = await api.waitForJob(this.props.cluster, job, this.controller.signal, current => this.update({ job: current }));
      this.update({ job: done });
      if (!this.stopped) { const capability = await api.gcCapability(this.props.cluster, this.controller.signal); this.update({ ready: capability.available === true }); }
      if (!this.stopped && this.props.onComplete) this.props.onComplete();
    } catch (error) { this.fail(error); }
    finally { this.busy(false); }
  };
  load = async () => {
    try { const [capability, job] = await Promise.all([api.gcCapability(this.props.cluster, this.controller.signal), api.latestGC(this.props.cluster, this.controller.signal)]); this.update({ ready: capability.available === true }); await this.observe(job); }
    catch (error) { this.fail(error); }
  };
  prepare = async () => {
    if (!this.state.ready || this.state.busy || this.props.disabled || active(this.state.job)) return;
    this.busy(true); this.update({ error: null });
    try { this.update({ plan: await api.planGC(this.props.cluster, this.controller.signal), acknowledged: false }); }
    catch (error) { this.fail(error); }
    finally { this.busy(false); }
  };
  confirm = async () => {
    const { plan, acknowledged, busy } = this.state;
    if (!plan || !acknowledged || busy) return;
    this.busy(true); this.update({ error: null });
    try {
      const job = await api.submitGC(this.props.cluster, plan, this.controller.signal);
      this.update({ plan: null, acknowledged: false, job });
      await this.observe(job);
    } catch (error) {
      this.fail(error);
      // An ambiguous POST is followed only by a read, never an automatic replay.
      try {
        const job = await api.latestGC(this.props.cluster, this.controller.signal);
        if (job && job.planId === plan.id) { this.update({ plan: null }); await this.observe(job); }
      } catch (_) { /* Keep the original submission error. */ }
    } finally { this.busy(false); }
  };
  resume = async () => {
    if (this.state.busy || this.props.disabled || !this.state.job) return;
    this.busy(true); this.update({ error: null });
    try { await this.observe(await api.resumeGC(this.props.cluster, this.state.job.id, this.controller.signal)); }
    catch (error) { this.fail(error); }
    finally { this.busy(false); }
  };
  render() {
    const { ready, job, plan, acknowledged, busy, error } = this.state;
    const progress = job && job.gc;
    const succeeded = job && job.state === 'succeeded' && progress && progress.state === 'finished' && progress.outcome === 'succeeded';
    const finished = progress && progress.state === 'finished';
    const stage = finished && progress.outcome === 'canceled' ? 'gcCanceled' : finished && progress.outcome === 'failed' ? 'gcFailedRestored' : active(job) && progress && progress.state === 'draining' && progress.executor_state === 'failed' ? 'gcEndingFailedTask' : active(job) ? `gcPhase_${progress && progress.state || 'queued'}` : succeeded ? 'gcSucceeded' : 'gcNeedsReview';
    return <section className={styles.gcPanel} aria-label={t('gcTitle')}>
      <div className={styles.gcHeading}><div><h3>{t('gcTitle')}</h3><p>{t('gcHint')}</p></div><Button disabled={!ready || this.props.disabled || busy || !!active(job)} loading={busy && !active(job)} onClick={this.prepare}>{t('gcPrepare')}</Button></div>
      {!ready && !active(job) && <p>{t('gcUnavailable')}</p>}
      {error && <Alert type="warning" showIcon message={error} />}
      {job && <Alert type={succeeded ? 'success' : active(job) ? 'info' : 'warning'} showIcon message={t(stage)} description={progress && progress.state === 'finished' ? t('gcWritesRestored') : active(job) ? t('gcRecoveryHint') : t('gcUnconfirmedHint')} action={job.state === 'failed' && !finished ? <Button disabled={this.props.disabled || busy} onClick={this.resume}>{t('gcResume')}</Button> : active(job) && !busy ? <Button onClick={this.load}>{t('gcRefresh')}</Button> : undefined} />}
      {progress && (progress.before || progress.after) && <dl className={styles.gcMetrics}>
        <div><dt>{t('gcBeforeAvailable')}</dt><dd>{formatResourceSize(progress.before && progress.before.available_bytes)}</dd></div>
        <div><dt>{t('gcAfterAvailable')}</dt><dd>{formatResourceSize(progress.after && progress.after.available_bytes)}</dd></div>
        <div><dt>{t('gcBeforeInodes')}</dt><dd>{formatInodeCount(progress.before && progress.before.free_inodes)}</dd></div>
        <div><dt>{t('gcAfterInodes')}</dt><dd>{formatInodeCount(progress.after && progress.after.free_inodes)}</dd></div>
      </dl>}
      <Modal title={t('gcConfirmTitle')} open={!!plan} onCancel={() => !busy && this.update({ plan: null, acknowledged: false })} onOk={this.confirm} okText={t('gcConfirm')} cancelText={t('cancel')} confirmLoading={busy} okButtonProps={{ disabled: !acknowledged || busy }} cancelButtonProps={{ disabled: busy }} closable={!busy} maskClosable={false}>
        <p>{this.props.clusterName}</p><p>{plan && plan.target.registryUrl}</p>
        <Alert type="warning" showIcon message={t('gcPauseWarning')} description={t('gcConfirmHint')} />
        <p><Checkbox checked={acknowledged} disabled={busy} onChange={event => this.update({ acknowledged: event.target.checked })}>{t('gcAcknowledge')}</Checkbox></p>
      </Modal>
    </section>;
  }
}
