import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import _ from 'lodash';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Collapse, Drawer, Form, Checkbox, Switch, Space, Select, Tooltip, Row, Col, InputNumber, Input, AutoComplete } from 'antd';
import { PlusCircleOutlined, MinusCircleOutlined, QuestionCircleFilled } from '@ant-design/icons';
import { getTeamInfo, getTeamInfoList, getNotifiesList } from '@/services/manage';
import { getAlertRulesCallbacks } from '@/services/warning';
import { useAlarmPermissions } from '@/components/AlarmWorkflow/Permissions';
import { channelLabel } from '@/components/AlarmWorkflow/locale';
import CreateReceiverGroup from '@/components/AlarmWorkflow/CreateReceiverGroup';
import ReceiverGroups from '@/pages/user/groups';
import { panelBaseProps } from '../../constants';
// @ts-ignore
import NotifyExtra from 'plus:/parcels/AlertRule/NotifyExtra';
// @ts-ignore
import NotifyChannelsTpl from 'plus:/parcels/AlertRule/NotifyChannelsTpl';

export default function Notify({ disabled, onGroupCreated }) {
  const { t } = useTranslation('alertRules');
  const { t: workflow } = useTranslation('alarmWorkflow');
  const { can } = useAlarmPermissions();
  const form = Form.useFormInstance();
  const [contactList, setContactList] = useState<{ key: string; label: string }[]>([]);
  const [notifyGroups, setNotifyGroups] = useState<{ id: string; name: string }[]>([]);
  const [knownGroups, setKnownGroups] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);
  const [callbacks, setCallbacks] = useState<string[]>([]);
  const requestId = useRef(0);
  const notify_channels = Form.useWatch('notify_channels', form) || [];
  const selected: string[] = (Form.useWatch('notify_groups', form) || []).map(String);
  const enabled = Form.useWatch('enable_status', form);
  const getGroups = useCallback(async (query = '') => {
    const id = ++requestId.current;
    setLoading(true);
    setLoadError(false);
    try {
      const res = await getTeamInfoList({ query });
      if (id !== requestId.current) return;
      const groups = (res.dat || []).map((group) => ({ ...group, id: String(group.id) }));
      setNotifyGroups(groups);
      setKnownGroups((previous) => ({ ...previous, ...Object.fromEntries(groups.map((group) => [group.id, group.name])) }));
    } catch {
      if (id === requestId.current) setLoadError(true);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);
  const searchGroups = useMemo(() => _.debounce(getGroups, 300), [getGroups]);
  useEffect(() => {
    getGroups();
    getNotifiesList()
      .then((res) => setContactList(res || []))
      .catch(() => {});
    getAlertRulesCallbacks()
      .then(setCallbacks)
      .catch(() => {});
    return () => {
      searchGroups.cancel();
      requestId.current++;
    };
  }, [getGroups, searchGroups]);
  useEffect(() => {
    let active = true;
    selected
      .filter((id) => !knownGroups[id])
      .forEach((id) => {
        getTeamInfo(id)
          .then((res) => {
            if (active && res?.user_group) setKnownGroups((previous) => ({ ...previous, [id]: res.user_group.name }));
          })
          .catch(() => {});
      });
    return () => {
      active = false;
    };
  }, [selected.join(' ')]);
  const options = _.uniqBy(
    [
      ...notifyGroups.map((group) => ({ value: group.id, label: group.name })),
      ...selected.map((id) => ({ value: id, label: knownGroups[id] || workflow('unavailableGroup', { id }) })),
    ],
    'value',
  );

  return (
    <>
      <Card {...panelBaseProps} title={t('notify_configs')}>
        <Alert className='alarm-workflow-help' type='info' showIcon message={workflow('notifyHelp')} />
        <Form.Item label={t('notify_channels')} name='notify_channels'>
          <Checkbox.Group disabled={disabled}>
            {_.uniqBy([...contactList, ...notify_channels.filter((key) => !contactList.some((item) => item.key === key)).map((key) => ({ key, label: key }))], 'key').map(
              (item) => (
                <Checkbox key={item.key} value={item.key}>
                  {channelLabel(item)}
                </Checkbox>
              ),
            )}
          </Checkbox.Group>
        </Form.Item>
        <NotifyChannelsTpl contactList={contactList} notify_channels={notify_channels} name={['extra_config', 'custom_notify_tpl']} />
        <Form.Item
          label={t('notify_groups')}
          name='notify_groups'
          dependencies={['notify_channels', 'enable_status']}
          rules={[
            {
              validator: async (_, ids) => {
                if (enabled && notify_channels.length && !ids?.length) throw new Error(workflow('notifyMissingGroup'));
              },
            },
          ]}
          extra={selected.length ? workflow('groupSelected', { count: selected.length }) : workflow('noGroups')}
        >
          <Select mode='multiple' showSearch filterOption={false} loading={loading} options={options} onSearch={searchGroups} onFocus={() => getGroups()} disabled={disabled} />
        </Form.Item>
        {loadError && (
          <Alert className='alarm-workflow-help' type='error' message={workflow('groupLoadFailed')} action={<Button onClick={() => getGroups()}>{workflow('retry')}</Button>} />
        )}
        {!disabled && (
          <div className='alarm-notify-tools'>
            <Button disabled={!can('/user-groups/add')} title={!can('/user-groups/add') ? workflow('noPermission') : undefined} onClick={() => setCreating(true)}>
              {workflow('createGroup')}
            </Button>
            <Button disabled={!can('/user-groups')} onClick={() => setManaging(true)}>
              {workflow('manageGroups')}
            </Button>
            <Button onClick={() => getGroups()}>{workflow('refresh')}</Button>
          </div>
        )}
        {!notify_channels.length && <Alert className='alarm-workflow-help' type='warning' message={workflow('noNotify')} />}
        <Collapse defaultActiveKey={[]}>
          <Collapse.Panel header={workflow('advancedNotify')} key='advanced' forceRender>
            <Alert className='alarm-workflow-help' type='info' message={workflow('callbackHelp')} />
            <Form.Item label={t('notify_recovered')}>
              <Space>
                <Form.Item name='notify_recovered' valuePropName='checked' style={{ marginBottom: 0 }}>
                  <Switch />
                </Form.Item>
                <Tooltip title={t(`notify_recovered_tip`)}>
                  <QuestionCircleFilled />
                </Tooltip>
              </Space>
            </Form.Item>
            <Form.Item shouldUpdate noStyle>
              {({ getFieldValue }) => {
                return (
                  <Row gutter={16}>
                    <Col span={8}>
                      <Form.Item label={t('recover_duration')} name='recover_duration' tooltip={t('recover_duration_tip', { num: getFieldValue('recover_duration') })}>
                        <InputNumber min={0} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item
                        label={t('notify_repeat_step')}
                        name='notify_repeat_step'
                        rules={[
                          {
                            required: true,
                          },
                        ]}
                        tooltip={t('notify_repeat_step_tip', { num: getFieldValue('notify_repeat_step') })}
                      >
                        <InputNumber min={0} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item
                        label={t('notify_max_number')}
                        name='notify_max_number'
                        rules={[
                          {
                            required: true,
                          },
                        ]}
                        tooltip={t('notify_max_number_tip')}
                      >
                        <InputNumber min={0} precision={0} style={{ width: '100%' }} />
                      </Form.Item>
                    </Col>
                  </Row>
                );
              }}
            </Form.Item>
            <Form.List name='callbacks'>
              {(fields, { add, remove }) => (
                <div>
                  <Space align='baseline'>
                    {t('callbacks')}
                    <PlusCircleOutlined className='control-icon-normal' onClick={() => add()} />
                  </Space>
                  {fields.map((field) => (
                    <Row gutter={16} key={field.key}>
                      <Col flex='auto'>
                        <Form.Item {...field} name={[field.name, 'url']}>
                          <AutoComplete
                            options={_.map(callbacks, (item) => {
                              return {
                                value: item,
                              };
                            })}
                            filterOption={(inputValue, option) => {
                              if (option && option.value && typeof option.value === 'string') {
                                return option.value.indexOf(inputValue) !== -1;
                              }
                              return true;
                            }}
                          />
                        </Form.Item>
                      </Col>
                      <Col flex='40px'>
                        <MinusCircleOutlined className='control-icon-normal' onClick={() => remove(field.name)} />
                      </Col>
                    </Row>
                  ))}
                </div>
              )}
            </Form.List>
            <Form.List name='annotations'>
              {(fields, { add, remove }) => (
                <div>
                  <Space align='baseline'>
                    {t('annotations')}
                    <PlusCircleOutlined className='control-icon-normal' onClick={() => add()} />
                  </Space>
                  {fields.map((field) => (
                    <Row gutter={16} key={field.key}>
                      <Col flex='120px'>
                        <Form.Item {...field} name={[field.name, 'key']}>
                          <AutoComplete
                            options={[
                              {
                                value: 'runbook_url',
                              },
                              {
                                value: 'dashboard_url',
                              },
                              {
                                value: 'summary',
                              },
                            ]}
                            style={{ width: 200 }}
                          />
                        </Form.Item>
                      </Col>
                      <Col flex='auto'>
                        <Form.Item {...field} name={[field.name, 'value']}>
                          <Input />
                        </Form.Item>
                      </Col>
                      <Col flex='40px'>
                        <MinusCircleOutlined className='control-icon-normal' onClick={() => remove(field.name)} />
                      </Col>
                    </Row>
                  ))}
                </div>
              )}
            </Form.List>
          </Collapse.Panel>
        </Collapse>
      </Card>
      <NotifyExtra contactList={contactList} notifyGroups={notifyGroups} />
      {creating && (
        <CreateReceiverGroup
          onClose={() => {
            setCreating(false);
            getGroups();
          }}
          onCreated={(group) => {
            setKnownGroups((previous) => ({ ...previous, [group.id]: group.name }));
            form.setFieldsValue({ notify_groups: _.uniq([...selected, group.id]) });
            onGroupCreated?.();
            setCreating(false);
            getGroups();
          }}
        />
      )}
      {managing && (
        <Drawer
          title={workflow('manageGroups')}
          visible
          width={Math.min(1000, window.innerWidth - 32)}
          onClose={() => {
            setManaging(false);
            getGroups();
          }}
          destroyOnClose
        >
          <ReceiverGroups embedded initialGroupId={selected[0]} onChanged={() => getGroups()} />
        </Drawer>
      )}
    </>
  );
}
