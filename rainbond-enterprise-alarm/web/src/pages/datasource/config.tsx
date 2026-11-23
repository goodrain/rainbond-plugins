import React from 'react';
import { withBasePath } from '@/utils/basePath';

export const sourceLogoMap = {
  prometheus: <img src={withBasePath('/logos/prometheus_logos.svg')} alt='' className='datasource-logo' height='46' />,
  elasticsearch: <img src={withBasePath('/logos/elasticSearch.svg')} alt='' className='datasource-logo' height='42' />, // 兼容 n9e
  'aliyun-sls': <img src={withBasePath('/logos/aliyun-sls.svg')} alt='' className='datasource-logo' height='52' />,
  'tencent-cls': <img src={withBasePath('/logos/tencent-cls.svg')} alt='' className='datasource-logo' height='52' />,
  jaeger: <img src={withBasePath('/logos/jaeger_logo.svg')} alt='' className='datasource-logo' height='46' />,
  ck: <img src={withBasePath('/logos/clickhouse.svg')} alt='' className='datasource-logo' height='52' />,
  zabbix: <img src={withBasePath('/logos/zabbix.svg')} alt='' className='datasource-logo' height='56' />,
  influxdb: <img src={withBasePath('/logos/influxdb.svg')} alt='' className='datasource-logo' height='56' />,
  opensearch: <img src={withBasePath('/logos/opensearch.svg')} alt='' className='datasource-logo' height='52' />,
  tdengine: <img src={withBasePath('/logos/tdengine.svg')} alt='' className='datasource-logo' height='56' />,
  loki: <img src={withBasePath('/logos/loki_logo.svg')} alt='' className='prometheus_logo' height='46' />,
};

