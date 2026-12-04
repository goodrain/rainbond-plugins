/*
 * Copyright 2022 Nightingale Team
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 */
import React, { useContext, useEffect, useState, createContext } from 'react';
import { Alert, Button, Descriptions, Form, message, Space, Steps, Switch } from 'antd';
import { useTranslation } from 'react-i18next';
import { Prompt, useHistory, useParams } from 'react-router-dom';
import _ from 'lodash';
import { CommonStateContext } from '@/App';
import { getPerm } from '@/services/common';
import { useAlarmPermissions } from '@/components/AlarmWorkflow/Permissions';
import { addStrategy, EditStrategy, validateRule } from '@/services/warning';
import { channelLabel } from '@/components/AlarmWorkflow/locale';
import Base from './Base';
import Rule from './Rule';
import Effective from './Effective';
import Notify from './Notify';
import { processFormValues, processInitialValues } from './utils';
import { defaultValues } from './constants';

interface IProps {
  type?: number;
  initialValues?: any;
}
export const FormStateContext = createContext({ disabled: false });

export default function RuleForm({ type, initialValues }: IProps) {
  const history = useHistory();
  const { bgid } = useParams<{ bgid: string }>();
  const { t } = useTranslation('alertRules');
  const { t: workflow } = useTranslation('alarmWorkflow');
  const [form] = Form.useForm();
  const { licenseRulesRemaining, profile } = useContext(CommonStateContext);
  const { can } = useAlarmPermissions();
  const admin = profile.roles?.includes('Admin') || profile.admin === true;
  const [groupWritable, setGroupWritable] = useState(admin);
  const targetGroupId = Number(initialValues?.group_id || bgid);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [dirty, setDirty] = useState(false);
  const disabled = type === 3 || !can(type === 1 ? '/alert-rules/put' : '/alert-rules/add') || !groupWritable;
  useEffect(() => {
    let active = true;
    setGroupWritable(admin);
    if (!admin && targetGroupId) {
      getPerm(String(targetGroupId), 'rw')
        .then((res) => {
          if (active) setGroupWritable(res.dat === true);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [admin, targetGroupId, profile.id]);
  const enabled = Form.useWatch('enable_status', form);
  const fieldStep = (field: string) => {
    if (['enable_status', 'effective_time', 'enable_in_bg', 'extra_config'].includes(field)) return 2;
    if (field.startsWith('notify_') || ['callbacks', 'annotations', 'recover_duration'].includes(field)) return 1;
    return 0;
  };
  const showInvalidField = (error) => {
    const field = error.errorFields?.[0];
    if (field) setStep(fieldStep(String(field.name[0])));
  };
  const next = async () => {
    if (disabled) {
      setStep((current) => Math.min(current + 1, 2));
      return;
    }
    try {
      await form.validateFields();
    } catch (error: any) {
      if (error.errorFields?.some((field) => fieldStep(String(field.name[0])) === step)) return;
    }
    setStep((current) => Math.min(current + 1, 2));
  };
  const getData = async () => {
    await form.validateFields();
    const values = _.cloneDeep(form.getFieldsValue(true));
    if (values.prod === 'anomaly' && (values.rule_config?.checked || (type !== 1 && licenseRulesRemaining === 0))) {
      throw new Error('Anomaly rule requires validation');
    }
    return processFormValues(values);
  };
  const check = async () => {
    setChecking(true);
    setChecked(false);
    try {
      const data = await getData();
      await validateRule(data);
      setChecked(true);
      message.success(workflow('checked'));
    } catch (error: any) {
      showInvalidField(error);
      if (!error.errorFields) message.warning(workflow('checkUnavailable'));
    } finally {
      setChecking(false);
    }
  };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const data = await getData();
      const res = type === 1 ? await EditStrategy(data, initialValues.group_id, initialValues.id) : await addStrategy([data], initialValues?.group_id || Number(bgid));
      const errors = type === 1 ? [] : Object.values(res.dat || {}).filter(Boolean);
      if (errors.length) {
        message.error(t('common:error.add'));
        return;
      }
      setDirty(false);
      message.success(t(type === 1 ? 'common:success.modify' : 'common:success.add'));
      history.push('/alert-rules');
    } catch (error: any) {
      showInvalidField(error);
      if (!error.errorFields) message.error(t('common:error.save', { defaultValue: '保存失败，请检查配置后重试' }));
    } finally {
      setSaving(false);
    }
  };
  useEffect(() => {
    form.setFieldsValue(type === 1 || type === 2 || type === 3 ? processInitialValues(_.cloneDeep(initialValues)) : { ..._.cloneDeep(defaultValues), group_id: Number(bgid) });
  }, [initialValues, type, bgid]);
  useEffect(() => {
    if (!dirty || saving) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, saving]);

  return (
    <FormStateContext.Provider value={{ disabled }}>
      <Prompt when={dirty && !saving} message={workflow('leaveDraft')} />
      <div className='alarm-rule-wizard'>
        <Form
          form={form}
          layout='vertical'
          disabled={disabled || saving}
          onValuesChange={() => {
            setDirty(true);
            setChecked(false);
          }}
        >
          {disabled && type !== 3 && <Alert className='alarm-workflow-help' type='info' message={workflow('noPermission')} />}
          <Steps current={step} size='small'>
            <Steps.Step title={workflow('stepCondition')} />
            <Steps.Step title={workflow('stepNotify')} />
            <Steps.Step title={workflow('stepConfirm')} />
          </Steps>
          <Form.Item name='enable_status' label={workflow('state')} valuePropName='checked'>
            <Switch checkedChildren={workflow('enabled')} unCheckedChildren={workflow('disabled')} />
          </Form.Item>
          <Form.Item name='disabled' hidden>
            <div />
          </Form.Item>
          <div className='alarm-wizard-panel' style={{ display: step === 0 ? undefined : 'none' }}>
            <Base />
            <Rule form={form} />
          </div>
          <div className='alarm-wizard-panel' style={{ display: step === 1 ? undefined : 'none' }}>
            <Notify
              disabled={disabled || saving}
              onGroupCreated={() => {
                setDirty(true);
                setChecked(false);
              }}
            />
          </div>
          <div className='alarm-wizard-panel' style={{ display: step === 2 ? undefined : 'none' }}>
            <Form.Item shouldUpdate noStyle>
              {() => (
                <Descriptions title={workflow('summary')} bordered size='small' column={1}>
                  <Descriptions.Item label={workflow('ruleName')}>{form.getFieldValue('name') || workflow('none')}</Descriptions.Item>
                  <Descriptions.Item label={workflow('channels')}>
                    {(form.getFieldValue('notify_channels') || []).map((key) => channelLabel({ key })).join('、') || workflow('none')}
                  </Descriptions.Item>
                  <Descriptions.Item label={workflow('groups')}>{workflow('groupSelected', { count: (form.getFieldValue('notify_groups') || []).length })}</Descriptions.Item>
                  <Descriptions.Item label={workflow('state')}>{enabled ? workflow('enabled') : workflow('disabled')}</Descriptions.Item>
                </Descriptions>
              )}
            </Form.Item>
            <Effective />
            <Alert showIcon type={checked ? 'success' : 'info'} message={workflow(checked ? 'checked' : 'checkHelp')} />
          </div>
        </Form>
        <div className='alarm-wizard-actions'>
          <Space wrap>
            {step > 0 && (
              <Button disabled={saving} onClick={() => setStep(step - 1)}>
                {workflow('previous')}
              </Button>
            )}
            {step < 2 && (
              <Button type='primary' disabled={saving} onClick={next}>
                {workflow('next')}
              </Button>
            )}
            {step === 2 && !disabled && (
              <>
                <Button loading={checking} disabled={saving} onClick={check}>
                  {workflow('check')}
                </Button>
                <Button type='primary' loading={saving} disabled={checking} onClick={save}>
                  {workflow(enabled ? 'saveEnable' : 'saveDisabled')}
                </Button>
              </>
            )}
            <Button disabled={saving} onClick={() => history.push('/alert-rules')}>
              {workflow('cancel')}
            </Button>
          </Space>
        </div>
      </div>
    </FormStateContext.Provider>
  );
}
