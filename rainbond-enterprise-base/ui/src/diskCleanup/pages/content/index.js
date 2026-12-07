import React, { PureComponent } from 'react';
import { Alert, Button, Checkbox, Collapse, InputNumber, Modal, Spin, Table, Tabs, Tag } from 'antd';
import Icon from './Icon';
import TaskResult from './TaskResult';
import { t } from '../../utils/intl';
import * as api from '../../api';
import { categories, validRule, summarize, selectedSummary, normalizePlan, normalizeTaskResult, resourcesFromScan, overviewWithScan, visibleResources, resourceSizeSummary, candidateAssessmentIncomplete, formatResourceSize, canExecuteResource, scanPolicyDirty, operationErrorKey } from './model';
import styles from './index.less';

const initialCluster = () => ({ rules: {}, appliedRules: {}, dirty: [], selectedIds: [], expanded: [], lastScan: null, completed: null, rows: [], overview: null, revision: 0, scanId: null, scanRefreshPending: false });
export default class DiskCleanup extends PureComponent {
  state = { gcing: false, activeCluster: '', clusters: [], contexts: {}, loading: true, scanning: false, saving: false, planning: false, ruleKey: null, ruleDraft: null, ruleAck: false, preview: false, executing: false, verifying: false, detail: null, confirmPlan: null, confirmationAck: false, error: null };
  epoch = 0;
  requestController = new AbortController();
  componentDidMount() { this.boot(); }
  componentWillUnmount() { this.unmounted = true; this.epoch += 1; this.requestController.abort(); }
  getClusterContext = () => this.state.contexts[this.state.activeCluster] || initialCluster();
  updateCluster = change => this.setState(prev => ({ contexts: { ...prev.contexts, [prev.activeCluster]: { ...prev.contexts[prev.activeCluster], ...(typeof change === 'function' ? change(prev.contexts[prev.activeCluster]) : change) } } }));
  setCluster = (id, change) => { if (!this.unmounted) this.setState(prev => ({ contexts: { ...prev.contexts, [id]: { ...(prev.contexts[id] || initialCluster()), ...change } } })); };
  handleError = error => { if (!this.unmounted) this.setState({ error: t(operationErrorKey(error)) }); };
  setGCBusy = gcing => { if (!this.unmounted) this.setState({ gcing }); };
  refreshAfterGC = () => this.loadCluster(this.state.activeCluster);
  boot = async () => {
    this.setState({ loading: true, error: null });
    try {
      const clusters = await api.clusters(this.props.baseInfo);
      if (this.unmounted) return;
      const requestedCluster = this.props.baseInfo?.region_name;
      const activeCluster = clusters.some(cluster => cluster.id === requestedCluster)
        ? requestedCluster : clusters[0] && clusters[0].id || '';
      this.setState({ clusters, activeCluster });
      if (activeCluster) await this.loadCluster(activeCluster); else this.setState({ loading: false });
    } catch (error) { this.handleError(error); if (!this.unmounted) this.setState({ loading: false }); }
  };
  loadCluster = async id => {
    const epoch = ++this.epoch;
    this.setState({ loading: true, error: null, installation: { phase: 'initializing' } });
    try {
      await api.waitForInstallation(id, this.requestController.signal, installation => {
        if (!this.unmounted && epoch === this.epoch) this.setState({ installation });
      });
      if (this.unmounted || epoch !== this.epoch) return;
      let activeJob = await api.latestJob(id);
      if (activeJob && activeJob.kind !== 'gc' && ['queued', 'running'].includes(activeJob.state)) {
        if (!this.unmounted && epoch === this.epoch) this.setState({ scanning: activeJob.kind === 'scan', executing: activeJob.kind === 'execute' });
        try {
          activeJob = await api.waitForJob(id, activeJob, this.requestController.signal);
        } catch (error) {
          if (this.unmounted || epoch !== this.epoch) return;
          this.handleError(error);
          activeJob = null;
        }
      }
      if (this.unmounted || epoch !== this.epoch) return;
      if (activeJob && activeJob.state === 'failed' && activeJob.kind !== 'gc' && !activeJob.task) this.handleError(new Error(activeJob.errorCode || 'TASK_FAILED'));
      const recoveredTask = await api.latestTask(id);
      // Execution invalidates its scan. Restore results from a fresh read-only scan,
      // without submitting the destructive task a second time or selecting leftovers.
      if (recoveredTask && activeJob && ['execute', 'reconcile'].includes(activeJob.kind)) await api.scan(id, this.requestController.signal);
      const [overview, policy, snapshot] = await Promise.all([api.overview(id), api.policies(id), api.latest(id)]);
      if (this.unmounted || epoch !== this.epoch) return;
      const rows = resourcesFromScan(snapshot);
      this.setCluster(id, { overview: overviewWithScan(overview, snapshot), rules: policy.rules, appliedRules: policy.rules, revision: policy.revision, rows, scanId: snapshot && snapshot.id, lastScan: snapshot && new Date(snapshot.createdAt).toLocaleTimeString(), selectedIds: [], expanded: [], completed: normalizeTaskResult(recoveredTask), scanRefreshPending: false, dirty: scanPolicyDirty(snapshot, policy.revision) });
    } catch (error) { if (epoch === this.epoch) this.handleError(error); }
    finally { if (!this.unmounted && epoch === this.epoch) this.setState({ loading: false, scanning: false, executing: false }); }
  };
  switchCluster = activeCluster => {
    if (this.state.gcing || this.state.scanning || this.state.executing || this.state.verifying || this.state.saving || this.state.planning) return;
    this.setState({ activeCluster, ruleKey: null, ruleDraft: null, preview: false, confirmPlan: null, confirmationAck: false, detail: null });
    this.loadCluster(activeCluster);
  };
  ruleSummary = key => {
    const rule = this.getClusterContext().rules[key] || {};
    if (key === 'nodeResources') return t('nodeRuleSummary');
    if (key === 'logs') return `${t('retainLogs')} ${rule.retentionDays || '—'} ${t('days')}`;
    return `${t('idle')} ${rule.idleDays ?? '—'} ${t('days')}${rule.keepCount ? ` · ${t('keep')} ${rule.keepCount} ${t('versions')}` : ''}`;
  };
  refreshScanMetadata = async (id, snapshot) => {
    const previous = this.state.contexts[id] || initialCluster();
    // A completed scan is already authoritative evidence. Preserve it even if
    // the subsequent capacity/policy refresh fails, but keep deletion locked.
    this.setCluster(id, { rows: resourcesFromScan(snapshot), scanId: snapshot.id,
      lastScan: new Date(snapshot.createdAt).toLocaleTimeString(), selectedIds: [], expanded: [],
      scanRefreshPending: true, overview: previous.overview ? overviewWithScan(previous.overview, snapshot) : null });
    const [overview, policy] = await Promise.all([api.overview(id), api.policies(id)]);
    this.setCluster(id, { overview: overviewWithScan(overview, snapshot), rules: policy.rules,
      appliedRules: policy.rules, revision: policy.revision, dirty: scanPolicyDirty(snapshot, policy.revision), scanRefreshPending: false });
  };
  scan = async () => {
    if (this.state.gcing || this.state.scanning || this.state.executing || this.state.verifying) return;
    const id = this.state.activeCluster;
    this.updateCluster({ selectedIds: [] });
    this.setState({ scanning: true, preview: false, confirmPlan: null, confirmationAck: false, error: null });
    try {
      const snapshot = await api.scan(id, this.requestController.signal);
      this.setCluster(id, { completed: null });
      await this.refreshScanMetadata(id, snapshot);
    } catch (error) { this.handleError(error); }
    finally { if (!this.unmounted) this.setState({ scanning: false }); }
  };
  openRule = (event, key) => { event.stopPropagation(); this.setState({ ruleKey: key, ruleDraft: { ...this.getClusterContext().rules[key] }, ruleAck: false }); };
  saveRule = async () => {
    const { activeCluster: id, ruleKey, ruleDraft, ruleAck } = this.state;
    if (!validRule(ruleKey, ruleDraft) || this.state.saving || this.state.verifying) return;
    this.setState({ saving: true, error: null });
    try {
      const policy = await api.saveRule(id, ruleKey, this.getClusterContext().revision, ruleDraft, ruleAck, this.requestController.signal, ruleKey !== 'logs');
      this.setCluster(id, { rules: policy.rules, revision: policy.revision, dirty: [ruleKey], selectedIds: [] });
      if (!this.unmounted) this.setState({ ruleKey: null, ruleDraft: null, preview: false, confirmPlan: null, confirmationAck: false });
    } catch (error) { this.handleError(error); }
    finally { if (!this.unmounted) this.setState({ saving: false }); }
  };
  prepare = async () => {
    if (this.state.planning || this.state.scanning || this.state.executing || this.state.verifying || this.state.saving || this.state.loading) return;
    const id = this.state.activeCluster;
    const current = this.getClusterContext();
    if (!current.scanId || current.scanRefreshPending || current.dirty.length || !current.selectedIds.length || !current.overview || current.overview.readOnly) return;
    const selected = current.rows.filter(row => current.selectedIds.includes(row.id));
    if (selected.length !== current.selectedIds.length || !selected.every(row => canExecuteResource(row, current.overview))) return;
    this.setState({ planning: true, confirmPlan: null, confirmationAck: false, error: null });
    try {
      const result = await api.plan(id, current.scanId, current.selectedIds);
      if (!this.unmounted) this.setState({ confirmPlan: normalizePlan(result), preview: true, confirmationAck: false });
    } catch (error) { this.handleError(error); }
    finally { if (!this.unmounted) this.setState({ planning: false }); }
  };
  execute = async () => {
    if (this.state.executing || this.state.verifying || this.state.scanning || this.state.saving || this.state.planning || !this.state.preview || !this.state.confirmPlan || !this.state.confirmationAck) return;
    const current = this.getClusterContext();
    if (!current.overview || current.overview.readOnly || current.scanRefreshPending || current.dirty.length) return;
    const { activeCluster: id, confirmPlan } = this.state;
    this.setState({ executing: true, error: null });
    this.setCluster(id, { completed: null });
    try {
      const task = await api.execute(id, confirmPlan.id, confirmPlan.hash, `plan-${confirmPlan.id}`, this.requestController.signal, job => {
        if (!this.unmounted) this.setState({ preview: false, confirmationAck: false });
        if (!this.unmounted && job.task) this.setCluster(id, { completed: normalizeTaskResult({ ...job.task, cleanupState: job.gcTarget ? job.state : undefined, gc: job.gc }), selectedIds: [] });
      });
      this.setCluster(id, { completed: normalizeTaskResult(task), selectedIds: [] });
      if (!this.unmounted) this.setState({ preview: false, confirmPlan: null, confirmationAck: false });
      const snapshot = await api.scan(id, this.requestController.signal);
      await this.refreshScanMetadata(id, snapshot);
      if (!this.unmounted) this.setState({ preview: false, confirmPlan: null, confirmationAck: false });
    } catch (error) { this.handleError(error); }
    finally { if (!this.unmounted) this.setState({ executing: false }); }
  };
  verifyTask = async () => {
    if (this.state.verifying || this.state.scanning || this.state.executing || this.state.loading || this.state.planning || this.state.saving) return;
    const id = this.state.activeCluster;
    const completed = this.getClusterContext().completed;
    if (!completed || !completed.id) return;
    this.setState({ verifying: true, error: null, preview: false, confirmPlan: null, confirmationAck: false });
    this.setCluster(id, { selectedIds: [] });
    try {
      const task = await api.verifyTask(id, completed.id, this.requestController.signal);
      this.setCluster(id, { completed: normalizeTaskResult(task) });
    } catch (error) { this.handleError(error); }
    finally { if (!this.unmounted) this.setState({ verifying: false }); }
  };
  resumeTask = async () => {
    if (this.state.verifying || this.state.scanning || this.state.executing || this.state.loading || this.state.planning || this.state.saving || this.state.gcing) return;
    const id = this.state.activeCluster;
    const { completed, overview } = this.getClusterContext();
    if (!completed || !completed.canResume || overview.readOnly) return;
    this.setState({ verifying: true, error: null, preview: false, confirmPlan: null, confirmationAck: false });
    this.setCluster(id, { selectedIds: [] });
    try {
      const task = await api.resumeTask(id, completed.id, this.requestController.signal);
      this.setCluster(id, { completed: normalizeTaskResult(task) });
      const snapshot = await api.scan(id, this.requestController.signal);
      await this.refreshScanMetadata(id, snapshot);
    } catch (error) { this.handleError(error); }
    finally { if (!this.unmounted) this.setState({ verifying: false }); }
  };
  renderStatus = row => <Tag color="green">{t(row.retirement ? (row.manifestTargets || []).length ? 'versionImageCleanupEligible' : 'recordRetirementEligible' : this.getClusterContext().overview.readOnly ? 'ruleMatch' : 'status_direct')}</Tag>;

  render() {
    const { activeCluster, clusters, scanning, ruleKey, ruleDraft, ruleAck, preview, executing, verifying, detail, loading, saving, planning, error, confirmPlan, confirmationAck } = this.state;
    if (this.state.installation && this.state.installation.phase !== 'ready') {
      const unsupported = this.state.installation.phase === 'unsupported';
      return <div className={styles.page} aria-live="polite">
        <Alert showIcon type={unsupported || !loading ? 'error' : 'info'}
          message={t(unsupported ? 'installationUpgradeRequired' : !loading ? 'installationIncomplete' : 'installationPreparing')}
          description={t(unsupported ? 'installationUpgradeBody' : 'installationPreparingBody')}
          action={!loading && <Button onClick={() => this.loadCluster(activeCluster)}>{t('retry')}</Button>} />
      </div>;
    }
    if (!activeCluster || !this.getClusterContext().overview) return <div className={styles.page}>{loading ? <div><Spin /><p>{t(executing ? 'cleanupRunning' : scanning ? 'scanning' : 'installationPreparing')}</p></div> : <Alert type="error" message={error || t('noClusters')} action={<Button onClick={this.boot}>{t('retry')}</Button>} />}</div>;
    const { appliedRules, dirty, selectedIds, expanded, lastScan, rows: scannedRows, overview, scanRefreshPending, completed } = this.getClusterContext();
    const hasScan = !!lastScan;

    const rows = hasScan ? visibleResources(scannedRows, overview) : [];
    const categoryLabel = key => t(['registry_unreferenced', 'rollbacks'].includes(key) ? `${key}Inventory` : key);
    const total = summarize(rows);
    const sizeLabel = entries => {
      const size = resourceSizeSummary(entries);
      if (!size.known) return <small>{t('sizeNotCollected')}</small>;
      const formatted = formatResourceSize(size.bytes);
      return size.unknown ? <React.Fragment>{formatted}<small className={styles.sizeNote}>{t('unknownSizeCount', { count: size.unknown })}</small></React.Fragment> : formatted;
    };
    const capacity = overview.capacityBytes === null ? null : overview.capacityBytes / 1024 ** 3;
    const used = capacity === null ? null : overview.usedBytes / 1024 ** 3;
    const available = overview.availableBytes === null ? null : overview.availableBytes / 1024 ** 3;
    const rate = capacity ? used / capacity * 100 : null;
    const display = (value, digits = 1) => value === null ? '—' : value.toFixed(digits);
    const provisionalPlan = selectedSummary(rows.filter(row => canExecuteResource(row, overview)), selectedIds);
    const plan = preview && confirmPlan ? confirmPlan : provisionalPlan;
    const capabilities = overview.capabilities || [];
    const assessmentIncomplete = categories.filter(category => category.key !== 'logs').some(category => candidateAssessmentIncomplete(scannedRows, overview, category.key));
    const completeEstimate = capabilities.length > 0 && capabilities.filter(c => c.category !== 'logs').every(c => c.status === 'ready');
    const selectedCategories = [...new Set(plan.items.map(row => row.category))];
    const stale = dirty.length > 0;
    const locked = this.state.gcing || verifying || scanRefreshPending || overview.readOnly || !hasScan || stale || scanning || executing || loading || saving || planning;
    const canSelect = row => !locked && canExecuteResource(row, overview);
    const toggleRows = (entries, checked) => {
      if (locked) return;
      const ids = new Set(entries.filter(canSelect).map(row => row.id));
      this.updateCluster(prev => ({ selectedIds: checked ? [...new Set([...prev.selectedIds, ...ids])] : prev.selectedIds.filter(id => !ids.has(id)) }));
    };
    const rowSelection = entries => ({
      selectedRowKeys: selectedIds,
      getCheckboxProps: row => ({ disabled: !canSelect(row), 'aria-label': row.name || row.id }),
      onSelect: (row, checked) => toggleRows([row], checked),
      onSelectAll: checked => toggleRows(entries, checked)
    });
    const ruleInvalid = !!ruleKey && !validRule(ruleKey, ruleDraft);
    const shortenLogs = ruleKey === 'logs' && ruleDraft && ruleDraft.retentionDays < appliedRules.logs.retentionDays;
    const clusterName = id => (clusters.find(cluster => cluster.id === id) || {}).name || id;
    const columns = [
      { title: t('name'), key: 'name', width: 265, render: (_, item) => <div className={styles.resourceName}><b>{item.name}</b><span>{item.owner}</span></div> },
      ...(!overview.readOnly ? [{ title: t('status'), key: 'status', width: 130, render: (_, item) => this.renderStatus(item) }] : []),
      { title: t('resourceSize'), key: 'resourceSize', width: 130, align: 'right', render: (_, item) => item.size === null ? t(['templates', 'rollbacks'].includes(item.category) ? 'imageSizeNotCollected' : 'sizeNotCollected') : formatResourceSize(item.sizeBytes) },
      { title: t('operation'), key: 'actions', width: 100, render: (_, item) => <Button type="link" onClick={() => this.setState({ detail: item })}>{t('details')}</Button> }
    ];

    return <div className={styles.page}>
      {overview.readOnly && <Alert type="info" showIcon message={t('readOnlyStage')} />}
      {scanRefreshPending && !scanning && !executing && !loading && <Alert type="warning" showIcon message={t('scanRefreshPending')} />}
      {error && <Alert type="error" showIcon message={error} closable onClose={() => this.setState({ error: null })} />}
      <Tabs type="card" className={styles.clusterTabs} activeKey={activeCluster} onChange={this.switchCluster}>{clusters.map(cluster => <Tabs.TabPane key={cluster.id} disabled={this.state.gcing || scanning || executing || verifying || saving || planning || loading} tab={cluster.name} />)}</Tabs>
      <section className={styles.diskHero} aria-label={t('overview')}>
        <div className={styles.diskHeroTop}>
          <div><div className={styles.diskEyebrow}><Icon type="hdd" /> {clusterName(activeCluster)} <span>· {overview.status === 'unknown' ? '—' : overview.nodes} {t('nodes')}</span></div><div className={styles.diskCapacity}><b>{display(capacity, 0)}</b><span>GiB</span><small>{t(overview.status === 'partial' ? 'coveredCapacity' : 'capacity')}</small></div></div>
          <div className={styles.diskScanAction}><Button type="primary" size="large" icon={<Icon type="scan" />} loading={scanning} disabled={this.state.gcing || executing || verifying || saving || planning || loading || !!ruleKey || preview} onClick={this.scan}>{t(hasScan ? 'scanAll' : 'startScan')}</Button><span>{hasScan ? `${t('lastScan')} ${lastScan}` : t('scanNoDelete')}</span></div>
        </div>
        <div className={styles.diskChartHeading}><span>{t('usageRate')}</span><strong className={rate !== null && rate > 80 ? styles.warningText : ''}>{rate !== null && rate > 80 && <Icon type="warning" />} {rate === null ? '—' : `${rate.toFixed(1)}%`}</strong></div>
        <div className={styles.diskTrack} role="img" aria-label={`${t('used')} ${display(used)} / ${capacity} GiB`}>
          <span className={styles.diskUsed} style={{ width: `${capacity ? Math.min(100, Math.max(0, used / capacity * 100)) : 0}%` }} />
        </div>
        <div className={styles.diskStats}>
          <div><span><i className={styles.diskUsed} />{t('used')}</span><b>{display(used)}<small>GiB</small></b></div>
          <div><span><i className={styles.diskFree} />{t('free')}</span><b>{display(available)}<small>GiB</small></b></div>
          <div className={styles.diskCleanupStat}><span><i className={styles.diskRecoverable} />{t('candidateResourceSize')}</span>{hasScan ? <b>{rows.length ? sizeLabel(rows) : '—'}</b> : <strong>{t(scanning ? 'scanning' : 'reclaimedUnknown')}</strong>}</div>
        </div>
        <div className={styles.diskStatusLine}><span>{hasScan ? t('resourceSizeScope') : t('firstScanHint')}</span>{stale && <Tag color="orange">{dirty.length} {t('pendingRules')}</Tag>}{hasScan && completeEstimate && <span>{t('conditional')} {formatResourceSize(total.conditional * 1024 ** 3)}</span>}</div>

      </section>
      {executing && !completed && <Alert type="info" showIcon message={t('cleanupRunning')} />}
      <TaskResult task={completed} disabled={this.state.gcing || scanning || executing || verifying || saving || planning || loading || preview || !!ruleKey} verifying={verifying} readOnly={overview.readOnly} onVerify={this.verifyTask} onResume={this.resumeTask} />

      {!hasScan && <div className={styles.firstScan}><Icon type={scanning ? 'loading' : 'file-search'} /><h3>{t(scanning ? 'scanning' : overview.readOnly ? 'inventoryFirstTitle' : 'firstScanTitle')}</h3><p>{t(overview.readOnly ? 'inventoryFirstBody' : 'firstScanBody')}</p><div>{categories.map(category => <span key={category.key}><Icon type={category.icon} /> {categoryLabel(category.key)}</span>)}</div></div>}
      {hasScan && <React.Fragment>
      <div className={styles.sectionHeading}><div><h2>{t('typesTitle')}</h2><p>{t('deletableOnly')}</p></div></div>
      {!rows.length && <Alert type="info" showIcon message={t(assessmentIncomplete ? 'candidateAssessmentIncomplete' : 'noDeletableResources')} />}
      {stale && <Alert className={styles.staleNotice} type="warning" showIcon message={t('rescan')} />}
      <Collapse bordered={false} className={styles.groups} activeKey={expanded} onChange={keys => this.updateCluster({ expanded: keys })} expandIconPosition="end">
        {categories.map(category => {
          const entries = rows.filter(row => row.category === category.key);
          const summary = summarize(entries);
          const sourceIncomplete = candidateAssessmentIncomplete(scannedRows, overview, category.key);
          const capability = capabilities.find(c => c.category === category.key);
          const configurable = capability && (category.key === 'logs' ? capability.canConfigure : capability.canConfigureScan || capability.canConfigure);
          return <Collapse.Panel key={category.key} className={!entries.length ? styles.emptyGroup : undefined} header={<div className={styles.groupHeader}>
            {!overview.readOnly && (<div className={styles.categorySelect} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}><Checkbox aria-label={`${t('selectType')} ${categoryLabel(category.key)}`} disabled={locked || !entries.some(canSelect)} checked={entries.some(canSelect) && entries.filter(canSelect).every(row => selectedIds.includes(row.id))} indeterminate={entries.filter(canSelect).some(row => selectedIds.includes(row.id)) && !entries.filter(canSelect).every(row => selectedIds.includes(row.id))} onChange={event => toggleRows(entries, event.target.checked)} /></div>)}
            <div className={styles.groupIdentity}><span className={styles.groupIcon}><Icon type={category.icon} /></span><div className={styles.groupName}><b>{categoryLabel(category.key)}</b></div></div>
            <div className={styles.groupDescription}><span>{category.key === 'logs' ? t('logsManagedSeparately') : entries.length ? `${summary.count} ${t('candidateItems')} · ${this.ruleSummary(category.key)}` : t(sourceIncomplete ? 'categoryAssessmentIncomplete' : 'noItems')}</span>{dirty.includes(category.key) && <small>{t('changes')}</small>}</div>
            <div className={styles.groupMetric}><span>{t('resourceSize')}</span><b className={styles.reclaimText}>{entries.length ? sizeLabel(entries) : '—'}</b></div>
          </div>} extra={<Button className={styles.ruleButton} size="small" icon={<Icon type="setting" />} aria-label={`${categoryLabel(category.key)} ${t('rules')}`} disabled={this.state.gcing || scanning || executing || verifying || saving || planning || loading || !configurable} onKeyDown={event => event.stopPropagation()} onClick={event => this.openRule(event, category.key)}>{t('rules')}</Button>}>
            <div className={styles.groupToolbar}><span>{t(overview.readOnly ? 'deletableOnly' : 'typeSelectionHint')}</span></div>
            {category.key === 'nodeResources' && entries.length ? [...new Set(entries.map(row => row.node))].map(node => {
              const nodeRows = entries.filter(row => row.node === node);
              return <section className={styles.nodeSection} key={node} aria-label={node}>
                <div className={styles.nodeHeading}><div className={styles.nodeIdentity}><span className={styles.nodeIcon}><Icon type="hdd" /></span><div><b>{node}</b><span>{nodeRows.length} {t('candidateItems')}</span></div></div><div className={styles.nodeReclaim}><span>{t('resourceSize')}</span><strong>{sizeLabel(nodeRows)}</strong></div></div>
                <Table className={styles.resourceTable} rowKey="id" rowSelection={overview.readOnly ? undefined : rowSelection(nodeRows)} dataSource={nodeRows} columns={[columns[0], { title: t('resourceType'), key: 'type', width: 110, render: (_, item) => t(item.resourceType) }, ...columns.slice(1)]} pagination={false} scroll={{ x: 710 }} />
              </section>;
            }) : <Table className={styles.resourceTable} rowKey="id" rowSelection={overview.readOnly ? undefined : rowSelection(entries)} dataSource={entries} columns={columns} pagination={false} scroll={{ x: 600 }} locale={{ emptyText: t(category.key === 'logs' ? 'logsManagedSeparately' : sourceIncomplete ? 'categoryAssessmentIncomplete' : 'noItems') }} />}
          </Collapse.Panel>;
        })}
      </Collapse>
      {!overview.readOnly && <footer className={styles.actionBar}><div><span>{t('selected')} <b>{selectedCategories.length}</b> {t('types')} · {plan.items.length} {t('items')}</span><strong>{plan.items.length ? sizeLabel(plan.items) : formatResourceSize(0)}</strong>{selectedCategories.length > 0 && <Button type="link" disabled={locked} onClick={() => this.updateCluster({ selectedIds: [] })}>{t('clear')}</Button>}</div><Button type="primary" size="large" disabled={locked || !plan.items.length} loading={planning} onClick={this.prepare}>{t(plan.items.length > 0 && plan.items.every(item => (item.manifestTargets || []).length > 0) ? 'deleteVersionImages' : plan.items.length > 0 && plan.items.every(item => item.retirement) ? 'retireRecords' : 'preview')}<Icon type="arrow-right" /></Button></footer>}

      </React.Fragment>}
      <Modal title={ruleKey ? `${t(ruleKey)} · ${t('rules')}` : t('rules')} open={!!ruleKey} width={520} onCancel={() => !saving && this.setState({ ruleKey: null, ruleDraft: null, ruleAck: false })} okText={t(ruleKey !== 'logs' ? 'saveRule' : 'savePolicy')} cancelText={t('cancel')} confirmLoading={saving} cancelButtonProps={{ disabled: saving }} closable={!saving} maskClosable={!saving} keyboard={!saving} okButtonProps={{ disabled: ruleInvalid || (shortenLogs && !ruleAck) }} onOk={this.saveRule}>
        {(ruleKey === 'templates' || ruleKey === 'rollbacks' || ruleKey === 'nodeResources') && <p className={styles.conditionHint}><Icon type="info-circle" /> {t(ruleKey === 'nodeResources' ? 'independentConditions' : 'allConditions')}</p>}
        {ruleDraft && <div className={styles.ruleForm}>{categories.find(c => c.key === ruleKey).fields.map(field => <div key={field}><label htmlFor={`cleanup-${field}`}>{t(field === 'keepCount' ? 'keep' : field === 'retentionDays' ? 'retainLogs' : field === 'idleDays' ? 'idle' : field)}</label><InputNumber id={`cleanup-${field}`} aria-describedby={ruleKey === 'nodeResources' ? `cleanup-help-${field}` : undefined} min={ruleKey === 'registry_unreferenced' && field === 'idleDays' ? 0 : 1} max={field === 'keepCount' ? 50 : 365} precision={0} value={ruleDraft[field]} onChange={value => this.setState({ ruleDraft: { ...ruleDraft, [field]: value }, ruleAck: false })} /> <span>{t(field === 'keepCount' ? 'versions' : 'days')}</span>{ruleKey === 'nodeResources' && <p id={`cleanup-help-${field}`} className={styles.fieldHint}>{t(`help_${ruleKey}_${field}`)}</p>}</div>)}</div>}
        {ruleInvalid && <p className={styles.warningText}>{t('ruleInvalid')}</p>}
        {ruleKey && <Alert type="info" showIcon message={ruleKey !== 'logs' ? t('scanRulesOnly') : t(`brief_${ruleKey}`, { count: ruleDraft && ruleDraft.keepCount || '—' })} />}
        {shortenLogs && <div className={styles.ruleWarning}><p>{t('logShorten')}</p><Checkbox checked={ruleAck} onChange={event => this.setState({ ruleAck: event.target.checked })}>{t('ruleAck')}</Checkbox></div>}
      </Modal>
      <Modal title={t('details')} open={!!detail} onCancel={() => this.setState({ detail: null })} footer={<Button onClick={() => this.setState({ detail: null })}>{t('close')}</Button>}>
        {detail && <div className={styles.detail}><h3>{detail.name}</h3><p>{clusterName(detail.cluster)} · {detail.owner}</p>{detail.path && <p>{detail.path}</p>}{detail.observedAt && <p>{t('observedAt')} · {new Date(detail.observedAt).toLocaleString()}</p>}{detail.lastModified && <p>{t('lastModified')} · {new Date(detail.lastModified).toLocaleString()}</p>}{(detail.images || []).map(image => <p key={image}>{image}</p>)}{(detail.manifestTargets || []).map(target => <p key={target.resourceId}>{target.locator.repository}@{target.locator.digest}</p>)}{detail.retentionDays !== undefined && <p>{t('retainLogs')} {detail.retentionDays} {t('days')}</p>}{[...(detail.references || []), ...(detail.related || [])].map(ref => <p key={ref.key}>{ref.name}</p>)}<h4>{t('detailReason')}</h4><p>{t(`reason_${detail.reason}`)}</p>{detail.actions.length > 0 && <React.Fragment><h4>{t('detailRefs')}</h4>{detail.actions.map(action => <p key={action.key}>{action.name} · {t(action.kind === 'templates' ? 'templateLoss' : 'rollbackLoss')}</p>)}</React.Fragment>}<h4>{t('detailImpact')}</h4><p>{t(detail.decision === 'protected' ? 'impactProtected' : detail.decision === 'policy' ? 'logRuleHint' : 'impactDirect')}</p></div>}
      </Modal>
      <Modal title={t('confirm')} open={preview} width={760} closable={!executing} maskClosable={false} keyboard={!executing} onCancel={() => !executing && this.setState({ preview: false, confirmPlan: null, confirmationAck: false })} okText={t(plan.metadataOnly ? 'confirmRecordRetirement' : 'confirm')} cancelText={t('cancel')} confirmLoading={executing} okButtonProps={{ disabled: locked || !plan.items.length || !confirmationAck }} cancelButtonProps={{ disabled: executing }} onOk={this.execute}>
        <p className={styles.muted}>{clusterName(activeCluster)}</p>
        <div className={styles.confirmStats}><div><span>{t('cleanupCount')}</span><b>{plan.items.length}<small>{t('items')}</small></b></div><div><span>{t('resourceSize')}</span><b>{plan.items.length ? sizeLabel(plan.items) : formatResourceSize(0)}</b></div></div>
        {plan.actions.length > 0 && <Alert type="warning" showIcon message={t('cleanupVersionImpact', { templates: plan.actions.filter(ref => ref.kind === 'templates').length, rollbacks: plan.actions.filter(ref => ref.kind === 'rollbacks').length })} />}
        <h3>{t('selectedResourceList')}</h3>
        <Table size="small" rowKey="id" dataSource={plan.items} pagination={{ pageSize: 8, showSizeChanger: false }} scroll={{ x: 580 }} columns={[
          { title: t('name'), key: 'name', render: (_, item) => <div className={styles.resourceName}><b>{item.name}</b>{item.owner && <span>{item.owner}</span>}</div> },
          { title: t('plannedAction'), key: 'action', width: 180, render: (_, item) => t(item.retirement ? (item.manifestTargets || []).length ? 'actionRemoveVersionImages' : 'actionRemoveRecord' : 'actionDeleteResource') },
          { title: t('resourceSize'), key: 'size', width: 130, render: (_, item) => item.size === null ? t(['templates', 'rollbacks'].includes(item.category) ? 'imageSizeNotCollected' : 'sizeNotCollected') : formatResourceSize(item.sizeBytes) }
        ]} />
        {plan.actions.length > 0 && <div className={styles.confirmImpacts}><h3>{t('affectedCapabilities')}</h3>{plan.actions.map(action => <p key={action.key}><b>{action.name}</b> · {t(action.kind === 'templates' ? 'templateLoss' : 'rollbackLoss')}</p>)}</div>}
        {plan.metadataOnly && <Alert type="info" showIcon message={t('recordRetirementWarning')} />}
        {plan.items.some(item => (item.manifestTargets || []).length > 0) && <Alert type="warning" showIcon message={t('versionImageCleanupWarning')} />}
        {plan.gcTarget && <Alert type="info" showIcon message={t('automaticReclamationNotice')} />}
        <p className={styles.previewNote}>{t('cleanupIrreversible')}</p>
        <Checkbox checked={confirmationAck} disabled={executing} onChange={event => this.setState({ confirmationAck: event.target.checked })}>{t('confirmSelectionAck')}</Checkbox>
      </Modal>
    </div>;
  }
}
