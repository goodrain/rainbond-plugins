/* eslint-disable consistent-return */
/* eslint-disable no-nested-ternary */
/* eslint-disable no-underscore-dangle */
/* eslint-disable camelcase */
/* eslint-disable react/sort-comp */
/* eslint-disable no-unused-expressions */
import logsUtil from '../../utils/logs';
import {
  Button,
  DatePicker,
  Form,
  Input,
  Pagination,
  Row,
  Select,
  Table,
  Tag,
  Tooltip
} from 'antd';
import locale from 'antd/es/date-picker/locale/zh_CN';
import moment from 'moment';
import 'moment/locale/zh-cn';
import React, { Fragment, PureComponent } from 'react';
import WatchMore from '../WatchMore/index';
import styles from './index.less';

moment.locale('zh-cn');

const { Option } = Select;
const { RangePicker } = DatePicker;
const { Search } = Input;

export default class Index extends PureComponent {
  constructor(props) {
    super(props);
    this.state = {
      name: '',
      query: '',
      appId: '',
      page: 1,
      page_size: 999,
      loading: true,
      logList: [],
      logsPage: 1,
      logsPageSize: 10,
      logsTotal: 1,
      adminList: [],
      adminLoading: false,
      apps: [],
      appLoading: false,
      teamQuery: '',
      teamLoading: false,
      teamApps: [],
      teamPage: 1,
      teamPageSize: 999,
      startTime: '',
      endTime: '',
      operationType: '',
      service_alias: '',
      optDetail: false,
      logsInfo: {}
    };
  }

  componentDidMount() {
    const { views } = this.props;
    if (views === 'app') {
      this.loadComponents();
    }
    this.handleViews();
    this.handleUser();
  }
  handleJump = (url = '', Info = {}) => {
    const { views } = this.props;
    const { teamNameInfo, appObj, componentObj, pluginInfo } = Info;
    if (views === 'enterprise' && url && teamNameInfo) {
      this.fetchDetail(
        'teamControl/joinTeam',
        {
          team_name: teamNameInfo.team_name
        },
        url
      );
    } else if (appObj) {
      this.fetchDetail(
        'application/fetchGroupDetail',
        {
          team_name: appObj.team_name,
          region_name: appObj.region,
          group_id: appObj.app_id
        },
        url
      );
    } else if (componentObj) {
      this.fetchDetail(
        'appControl/fetchDetail',
        {
          team_name: componentObj.team_name,
          app_alias: componentObj.service_alias
        },
        url
      );
    } else if (pluginInfo) {
      this.fetchDetail(
        'plugin/getPluginVersions',
        {
          team_name: pluginInfo.team_name,
          plugin_id: pluginInfo.plugin_id
        },
        url
      );
    } else {
      this.handleRouter(url);
    }
  };

  fetchDetail = (type, payload, url = '') => {
    const { dispatch } = this.props;
    dispatch({
      type,
      payload,
      callback: () => {
        this.handleRouter(url);
      }
    });
  };
  handleViews = () => {
    const { views } = this.props;
    if (views === 'enterprise') {
      this.loadOperationLog();
    } else if (views === 'teams') {
      this.fetchTeamOperationLogs();
    } else {
      this.fetchAppLogs();
    }
  };
  handleUser = () => {
    const { views } = this.props;
    if (views === 'enterprise') {
      this.loadUser();
    } else {
      this.loadMembers();
    }
    if (views === 'teams') {
      this.loadApps();
    }
  };
  handleSearch = name => {
    this.setState(
      {
        name,
        page: 1
      },
      () => {
        this.handleUser();
      }
    );
  };
  handleSearchApp = teamQuery => {
    this.setState(
      {
        teamQuery,
        teamPage: 1
      },
      () => {
        this.handleUser();
      }
    );
  };
  handleChangeApp = appId => {
    this.setState(
      {
        appId
      },
      () => {
        this.handleViews();
      }
    );
  };

  handleSearchComponent = service_alias => {
    this.setState(
      {
        service_alias
      },
      () => {
        this.loadComponents();
      }
    );
  };
  handleChange = value => {
    if (value === '') {
      this.setState(
        {
          loading: true,
          name: ''
        },
        () => {
          this.handleViews();
        }
      );
    }
    this.setState(
      {
        loading: true,
        name: value,
        logsPage: 1
      },
      () => {
        this.handleViews();
      }
    );
  };

  handleChangeType = value => {
    this.setState(
      {
        operationType: value,
        logsPage: 1
      },
      () => {
        this.handleViews();
      }
    );
  };
  handleChangeComponent = value => {
    if (value === '') {
      this.setState(
        {
          loading: true,
          service_alias: ''
        },
        () => {
          this.handleViews();
        }
      );
    }
    this.setState(
      {
        loading: true,
        service_alias: value,
        logsPage: 1
      },
      () => {
        this.handleViews();
      }
    );
  };

  fetchTeamOperationLogs = () => {
    const { dispatch, baseInfo } = this.props;
    const {
      logsPage,
      logsPageSize,
      name,
      startTime,
      endTime,
      query,
      appId
    } = this.state;

    dispatch({
      type: 'index/fetchTeamOperationLogs',
      payload: {
        query,
        name,
        app_id: appId,
        page: logsPage,
        page_size: logsPageSize,
        start_time: startTime,
        end_time: endTime,
        team_name: baseInfo?.globalUtile.getCurrTeamName()
      },
      callback: res => {
        if (res && res._code === 200) {
          this.setState({
            loading: false,
            logList: res.list,
            logsTotal: res.total || 1
          });
        }
      }
    });
  };
  fetchAppLogs = () => {
    const { dispatch, appID, baseInfo } = this.props;
    const {
      query,
      logsPage,
      logsPageSize,
      name,
      startTime,
      endTime,
      service_alias
    } = this.state;
    dispatch({
      type: 'application/fetchAppLogs',
      payload: {
        query,
        name,
        page: logsPage,
        page_size: logsPageSize,
        start_time: startTime,
        end_time: endTime,
        team_name: baseInfo?.globalUtile.getCurrTeamName(),
        group_id: appID,
        service_alias
      },
      callback: res => {
        if (res && res._code === 200) {
          this.setState({
            loading: false,
            logList: res.list,
            logsTotal: res.total || 1
          });
        }
      }
    });
  };

  loadOperationLog = () => {
    const { dispatch, baseInfo } = this.props;
    const {
      logsPage,
      logsPageSize,
      name,
      startTime,
      endTime,
      operationType,
      query
    } = this.state;
    dispatch({
      type: 'global/fetchOperationLogs',
      payload: {
        query,
        enterprise_id: baseInfo?.enterprise_id,
        page: logsPage,
        page_size: logsPageSize,
        name,
        start_time: startTime,
        end_time: endTime,
        operation_type: operationType
      },
      callback: res => {
        if (res && res._code === 200) {
          this.setState({
            loading: false,
            logList: res.list,
            logsTotal: res.total || 1
          });
        }
      }
    });
  };

  loadUser = () => {
    const { dispatch, baseInfo } = this.props;
    const { page, page_size, name } = this.state;
    dispatch({
      type: 'global/fetchEnterpriseUsers',
      payload: {
        enterprise_id: baseInfo?.enterprise_id,
        page,
        page_size,
        name
      },
      callback: res => {
        if (res && res._code === 200) {
          this.setState({
            adminList: res.list || [],
            adminLoading: false,
            name: ''
          });
        }
      }
    });
  };
  loadApps = () => {
    const { dispatch, baseInfo } = this.props;
    const { teamPage, teamPageSize, teamQuery } = this.state;
    const teamName = baseInfo?.globalUtile.getCurrTeamName();
    const regionName = baseInfo?.globalUtile.getCurrRegionName();
    dispatch({
      type: 'global/getTeamAppList',
      payload: {
        team_name: teamName,
        region: regionName,
        query: teamQuery,
        page: teamPage,
        page_size: teamPageSize
      },
      callback: res => {
        if (res && res._code === 200) {
          this.setState({
            teamQuery: '',
            teamLoading: false,
            teamApps: res.list
          });
        }
      }
    });
  };
  loadMembers = () => {
    const { dispatch, baseInfo } = this.props;
    const { page, page_size, name } = this.state;
    const teamName = baseInfo?.globalUtile.getCurrTeamName();
    const regionName = baseInfo?.globalUtile.getCurrRegionName();
    dispatch({
      type: 'teamControl/fetchTeamMember',
      payload: {
        team_name: teamName,
        region_name: regionName,
        page,
        page_size,
        name
      },
      callback: res => {
        if (res && res._code === 200) {
          this.setState({
            adminLoading: false,
            name: '',
            adminList: res.list || []
          });
        }
      }
    });
  };
  loadComponents = () => {
    const { dispatch, appID, baseInfo } = this.props;
    const { service_alias } = this.state;
    dispatch({
      type: 'application/fetchApps',
      payload: {
        team_name: baseInfo?.globalUtile.getCurrTeamName(),
        region_name: baseInfo?.globalUtile.getCurrRegionName(),
        group_id: appID,
        query: service_alias,
        page: 1,
        page_size: 99
      },
      callback: res => {
        if (res && res._code == 200) {
          this.setState({
            appLoading: false,
            service_alias: '',
            apps: res.list || []
          });
        }
      }
    });
  };

  disabledDate = current => {
    return (
      current &&
      (moment(new Date()).subtract(1, 'years') > current ||
        current > moment().endOf('day'))
    );
  };

  range = (start, end) => {
    const result = [];
    for (let i = start; i < end; i++) {
      result.push(i);
    }
    return result;
  };

  onPageChange = logsPage => {
    this.setState({ logsPage, loading: true }, () => {
      this.handleViews();
    });
  };
  onShowSizeChange = (logsPage, logsPageSize) => {
    this.setState(
      {
        logsPage,
        logsPageSize,
        loading: true
      },
      () => {
        this.handleViews();
      }
    );
  };
  handleChangeTimes = values => {
    let startTime = '';
    let endTime = '';

    if (values && values.length > 1) {
      startTime = moment(values[0])
        .locale('zh-cn')
        .startOf('day')
        .format('YYYY-MM-DD HH:mm:ss');
      endTime = moment(values[1])
        .locale('zh-cn')
        .endOf('day')
        .format('YYYY-MM-DD HH:mm:ss');
    }

    this.setState(
      {
        loading: true,
        logsPage: 1,
        startTime,
        endTime
      },
      () => {
        this.handleViews();
      }
    );
  };
  handleSubmit = (values) => {
    this.handleData(values);
  };
  handleData = (values) => {
    let startTime = '';
    let endTime = '';
    if (values.times && values.times.length > 1) {
      startTime = moment(values.times[0])
        .locale('zh-cn')
        .format('YYYY-MM-DD HH:mm:ss');
      endTime = moment(values.times[1])
        .locale('zh-cn')
        .format('YYYY-MM-DD HH:mm:ss');
    }
    const query = values.query || '';
    const name = values.name || '';
    const operationType = values.operationType || '';
    const service_alias = values.service_alias || '';
    this.setState(
      {
        loading: true,
        logsPage: 1,
        query,
        name,
        operationType,
        service_alias,
        startTime,
        endTime
      },
      () => {
        this.handleViews();
      }
    );
  };

  handleRouter = (data) => {
    const { jumpRouter } = this.props;
    if (jumpRouter) {
      jumpRouter(data);
    }
  };

  render() {
    const { views, formatMessage, baseInfo } = this.props;
    const { adminList, logList, logsPage, logsPageSize, logsTotal, apps, teamApps, adminLoading, appLoading, loading, optDetail } = this.state;

    const logs = logsUtil.fetchOperationType();
    const formItemLayout = {
      labelCol: {
        xs: {
          span: 0
        },
        sm: {
          span: 0
        }
      },
      wrapperCol: {
        xs: {
          span: 24
        },
        sm: {
          span: 24
        }
      }
    };

    let columns = [
      {
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.user' }),
        align: 'center',
        width: 200,
        dataIndex: 'real_name',
        render: (val, data) => {
          return (
            <Tooltip
              placement="top"
              title={
                <div>
                  <div>{formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.real_name.username' })}{data.username}</div>
                  <div>{formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.real_name.email' })}{data.email}</div>
                </div>
              }
            >
              {val}
            </Tooltip>
          );
        }
      }
    ];
    if (views === 'enterprise') {
      columns.push({
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.type' }),
        align: 'center',
        width: 150,
        dataIndex: 'operation_type',
        render: val => {
          return <span>{logs[val] || '-'}</span>;
        }
      });
    }
    if (views === 'teams') {
      columns.push({
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.appName' }),
        align: 'center',
        width: 250,
        dataIndex: 'app_name',
        render: (val, data) => {
          return (
            <div>
              {data.is_delete && val ? (
                val
              ) : val ? (
                <div
                  onClick={() => {
                    this.handleRouter(`/team/${baseInfo?.globalUtile.getCurrTeamName()}/region/${baseInfo?.globalUtile.getCurrRegionName()}/apps/${data.app_id}`)
                  }}
                >
                  {val}
                </div>
              ) : (
                '-'
              )}
            </div>
          );
        }
      });
    }
    if (views === 'app') {
      columns.push({
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.service_cname' }),
        align: 'center',
        width: 250,
        dataIndex: 'service_cname',
        render: (val, data) => {
          return (
            <div>
              {data.is_delete && val ? (
                val
              ) : val ? (
                <div
                  onClick={() => {
                    this.handleRouter(`/team/${baseInfo?.globalUtile.getCurrTeamName()}/region/${baseInfo?.globalUtile.getCurrRegionName()}/components/${data.service_alias}/overview`)
                  }}
                >
                  {val}
                </div>
              ) : (
                '-'
              )}
            </div>
          );
        }
      });
    }
    const operation = [
      {
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.time' }),
        dataIndex: 'create_time',
        rowKey: 'create_time',
        align: 'center',
        width: 200,
        render: val => {
          return (
            <span>
              {moment(val)
                .locale('zh-cn')
                .format('YYYY-MM-DD HH:mm:ss')}
            </span>
          );
        }
      },
      {
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.content' }),
        // align: 'center',
        rowKey: 'comment',
        dataIndex: 'comment',
        render: (val, data) => {
          return (
            <span>
              {data.is_openapi && <Tag color="green">OpenAPI</Tag>}
              {logsUtil.fetchLogsContent(val, this.handleJump)}
            </span>
          );
        }
      },
      {
        title: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.detail' }),
        width: 250,
        dataIndex: 'optDetail',
        rowKey: 'optDetail',
        render: (_, data) => {
          const { information_type, new_information, old_information } = data;
          if (
            information_type !== 'no_details' &&
            (new_information || old_information)
          ) {
            return (
              <div>
                <Tag
                  color="blue"
                  style={{ cursor: 'pointer' }}
                  onClick={() => {
                    this.setState({ logsInfo: data, optDetail: true });
                  }}
                >
                  {formatMessage({ id: 'teamManage.tabs.dynamic.table.btn.checkDetail' })}
                </Tag>
              </div>
            );
          }
          return null;
        }
      }
    ];
    columns = [...columns, ...operation];
    const marginRight = views === 'teams' ? '8px' : '20px';
    return (
      <Fragment>
        <Form onFinish={this.handleSubmit}>
          <Row type="flex" align="middle"
            style={{
              background: views == 'app' ? '#f5f6f8' : '',
              borderRadius: 5,
              boxShadow: views == 'app' ? 'rgb(36 46 66 / 16%) 1px 2px 5px 0px' : '',
              padding: views == 'app' ? 10 : '10px 0',
              marginBottom: 20,
              border: views == 'app' ? '1px solid #e8e8e8' : '',
              display: 'flex'
            }}
          >

            <Form.Item {...formItemLayout} name="query">
              <Search
                autoComplete="off"
                placeholder={formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.operation.content' })}
                onSearch={this.handleData}
                style={{ width: 249, marginRight }}
              />
            </Form.Item>
            <Form.Item {...formItemLayout} name="name">
              <Select
                showSearch
                placeholder={formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.select.user' })}
                loading={adminLoading}
                style={{ width: '178px', marginRight }}
                defaultActiveFirstOption={false}
                filterOption={false}
                notFoundContent={null}
                onSearch={this.handleSearch}
                onChange={this.handleChange}
              >
                <Option key={0} value="">
                  {formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.allUser' })}
                </Option>
                {adminList &&
                  adminList.length > 0 &&
                  adminList.map(item => {
                    const { nick_name, real_name, user_id } = item;
                    return (
                      <Option
                        key={user_id}
                        value={nick_name}
                        title={`${real_name}(${nick_name})`}
                      >
                        {real_name}({nick_name})
                      </Option>
                    );
                  })}
              </Select>
            </Form.Item>
            {views === 'enterprise' && (
              <Form.Item
                {...formItemLayout}
                name="operationType"
                rules={[
                  {
                    required: false,
                    message: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.select.type' })
                  }
                ]}
              >
                <Select
                  placeholder={formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.select.type' })}
                  style={{ width: '178px', marginRight: '20px' }}
                  onChange={this.handleOperationType}
                >
                  <Option key={0} value="">
                    {formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.allType' })}
                  </Option>
                  {Object.keys(logs).map((item, index) => (
                    <Option key={index + 1} value={item}>{logs[item]}</Option>
                  ))}
                </Select>
              </Form.Item>
            )}
            {views === 'teams' && (
              <Form.Item {...formItemLayout} name="service_alias">
                <Select
                  showSearch
                  style={{
                    width: '178px',
                    marginRight
                  }}
                  placeholder={formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.select.app' })}
                  loading={this.state.teamLoading}
                  defaultActiveFirstOption={false}
                  filterOption={false}
                  notFoundContent={null}
                  onSearch={this.handleSearchApp}
                  onChange={this.handleChangeApp}
                >
                  <Option key={0} value="">
                    {formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.allApp' })}
                  </Option>
                  {teamApps &&
                    teamApps.length > 0 &&
                    teamApps.map(item => {
                      const { group_id, group_name } = item;
                      return (
                        <Option key={group_id} value={group_id}>
                          {group_name}
                        </Option>
                      );
                    })}
                </Select>
              </Form.Item>
            )}
            {views === 'app' && (
              <Form.Item
                {...formItemLayout}
                name="service_alias"
              >
                <Select
                  showSearch
                  style={{
                    width: '178px',
                    marginRight
                  }}
                  placeholder={formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.select.component' })}
                  loading={appLoading}
                  defaultActiveFirstOption={false}
                  filterOption={false}
                  notFoundContent={null}
                  onSearch={this.handleSearchComponent}
                  onChange={this.handleChangeComponent}
                >
                  <Option key={0} value="">
                    {formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.allComponent' })}
                  </Option>
                  {apps &&
                    apps.length > 0 &&
                    apps.map(item => {
                      const { service_id, service_cname, service_alias } = item;
                      return (
                        <Option
                          key={service_id}
                          value={service_alias}
                          title={service_cname}
                        >
                          {service_cname}
                        </Option>
                      );
                    })}
                </Select>
              </Form.Item>
            )}
            <Form.Item
              {...formItemLayout}
              name="times"
              rules={[
                {
                  required: false,
                  message: formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.select.time' })
                }
              ]}
            >
              <RangePicker
                style={{ width: '178px', marginRight: '20px' }}
                onChange={this.handleChangeTimes}
                locale={locale}
              />
            </Form.Item>
            <Form.Item {...formItemLayout}>
              <Button type="primary" htmlType="submit">
                {formatMessage({ id: 'auditEnterprise.tabs.operation_log.th.search' })}
              </Button>
            </Form.Item>
          </Row>
        </Form>
        <Table
          className={styles.tables}
          loading={loading}
          size="middle"
          pagination={false}
          dataSource={logList || []}
          columns={columns}
          style={views == 'app' ?
            {
              borderRadius: 5,
              boxShadow: 'rgb(36 46 66 / 16%) 1px 2px 5px 0px',
            }
            : {}
          }
        />
        {Number(logsTotal) > logsPageSize &&
          <Pagination
            style={{ margin: '20px 0', float: 'right' }}
            size="default"
            current={logsPage}
            pageSize={logsPageSize}
            showSizeChanger
            total={Number(logsTotal)}
            defaultCurrent={1}
            onChange={this.onPageChange}
            pageSizeOptions={['5', '10', '20', '50']}
            onShowSizeChange={this.onShowSizeChange}
          />}

        {/* 查看详情 */}
        {optDetail && (
              <WatchMore
                formatMessage={formatMessage}
                onCancel={() => {
                  this.setState({ optDetail: false });
                }}
                logsInfo={this.state.logsInfo}
              />
            )}
      </Fragment>
    );
  }
}
