import React, { useState } from 'react';
import { Alert, Button, Drawer, Form, Input, message, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { addTeamUser, createTeam } from '@/services/manage';
import AddUser from '@/pages/user/component/addUser';
import { useAlarmPermissions } from './Permissions';

interface Props {
  onClose: () => void;
  onCreated: (group: { id: string; name: string }) => void;
}

export default function CreateReceiverGroup({ onClose, onCreated }: Props) {
  const { t } = useTranslation('alarmWorkflow');
  const { can } = useAlarmPermissions();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<{ id: string; name: string }>();
  const [memberIds, setMemberIds] = useState<number[]>([]);
  const [uncertain, setUncertain] = useState(false);
  const submit = async () => {
    let values;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    let group = created;
    try {
      if (!group) {
        const id = await createTeam({ name: values.name.trim(), note: values.note || '' });
        if (id === undefined || id === null || String(id) === '') throw new Error('Missing group ID');
        group = { id: String(id), name: values.name.trim() };
        setCreated(group);
      }
      if (memberIds.length) await addTeamUser(group.id, { ids: memberIds });
      message.success(t('created'));
      onCreated(group);
    } catch {
      if (group) message.error(t('memberRetry'));
      else {
        setUncertain(true);
        message.error(t('groupCreateFailed'));
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <Drawer
      className='alarm-create-receiver-group'
      title={t('createGroup')}
      visible
      width={Math.min(760, window.innerWidth - 32)}
      closable={!saving}
      maskClosable={!saving}
      keyboard={!saving}
      onClose={onClose}
      footer={
        <Space>
          <Button disabled={saving} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type='primary' loading={saving} disabled={!can('/user-groups/add') || uncertain} onClick={submit}>
            {t('save')}
          </Button>
        </Space>
      }
    >
      <Alert className='alarm-workflow-help' type='info' showIcon message={t('creatorMember')} />
      {uncertain && <Alert className='alarm-workflow-help' type='warning' message={t('groupCreateFailed')} />}
      <Form name='receiver-group' form={form} layout='vertical'>
        <Form.Item name='name' label={t('groupName')} rules={[{ required: true, whitespace: true }]}>
          <Input disabled={!!created || saving} />
        </Form.Item>
        <Form.Item name='note' label={t('note')}>
          <Input.TextArea disabled={!!created || saving} />
        </Form.Item>
      </Form>
      {can('/users') && (
        <div style={{ pointerEvents: saving ? 'none' : undefined }}>
          <h3>{t('chooseMembers')}</h3>
          <AddUser onSelect={(ids) => setMemberIds(ids.map(Number))} />
        </div>
      )}
      {!can('/user-groups/add') && <Alert type='warning' message={t('noPermission')} />}
    </Drawer>
  );
}
