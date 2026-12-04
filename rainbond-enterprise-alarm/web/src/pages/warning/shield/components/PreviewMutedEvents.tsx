import React, { useState, useContext } from 'react';
import { Alert, Button, Modal, Tooltip, Tag, Table } from 'antd';
import { useTranslation } from 'react-i18next';
import _ from 'lodash';
import moment from 'moment';
import { Link } from 'react-router-dom';
import { previewMutedEvents } from '@/services/shield';
import { CommonStateContext } from '@/App';
import { SeverityColor } from '@/pages/event';
import { processFormValues } from './utils';

interface Props {
  form: any;
}

export default function PreviewMutedEvents(props: Props) {
  const { t } = useTranslation('AlertCurEvents');
  const { t: workflow } = useTranslation('alarmWorkflow');
  const { groupedDatasourceList } = useContext(CommonStateContext);
  const { form } = props;
  const [visible, setVisible] = useState(false);
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const columns = [
    {
      title: t('prod'),
      dataIndex: 'rule_prod',
      width: 100,
      render: (value) => {
        return t(`AlertHisEvents:rule_prod.${value}`);
      },
    },
    {
      title: t('common:datasource.id'),
      dataIndex: 'datasource_id',
      width: 100,
      render: (value, record) => {
        return _.find(groupedDatasourceList?.[record.cate], { id: value })?.name || '-';
      },
    },
    {
      title: t('rule_name'),
      dataIndex: 'rule_name',
      render(title, { id, tags }) {
        return (
          <>
            <div>
              <Link to={`/alert-cur-events/${id}`}>{title}</Link>
            </div>
            <div>
              {_.map(tags, (item) => {
                return (
                  <Tooltip key={item} title={item}>
                    <Tag color='purple' style={{ maxWidth: '100%' }}>
                      <div
                        style={{
                          maxWidth: 'max-content',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item}
                      </div>
                    </Tag>
                  </Tooltip>
                );
              })}
            </div>
          </>
        );
      },
    },
    {
      title: t('trigger_time'),
      dataIndex: 'trigger_time',
      width: 120,
      render(value) {
        return moment(value * 1000).format('YYYY-MM-DD HH:mm:ss');
      },
    },
  ];
  const fetchData = (values) => {
    setLoading(true);
    previewMutedEvents(processFormValues(values), values.group_id)
      .then((res) => {
        setData(res.dat || []);
      })
      .finally(() => setLoading(false));
  };

  return (
    <>
      <Button
        onClick={() => {
          form.validateFields().then((values: any) => {
            setVisible(true);
            fetchData(values);
          });
        }}
      >
        {workflow('previewMute')}
      </Button>
      <Modal
        title={workflow('previewMute')}
        visible={visible}
        footer={[
          <Button
            key='cancel'
            onClick={() => {
              setVisible(false);
            }}
          >
            {workflow('close')}
          </Button>,
        ]}
        onCancel={() => {
          setVisible(false);
        }}
        width={800}
      >
        <Alert className='alarm-workflow-help' type='info' showIcon message={workflow('previewHelp')} />
        <Table
          size='small'
          tableLayout='fixed'
          rowKey='id'
          columns={columns}
          dataSource={data}
          rowClassName={(record: { severity: number; is_recovered: number }) => {
            return SeverityColor[record.is_recovered ? 3 : record.severity - 1] + '-left-border';
          }}
          loading={loading}
          pagination={false}
          scroll={{
            y: 450,
          }}
        />
      </Modal>
    </>
  );
}
