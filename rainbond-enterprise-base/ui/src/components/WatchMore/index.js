import { Card, Col, Modal, Row, Table } from 'antd';
import CodeMirrorComPonent from 'codemirror';
import 'codemirror/addon/merge/merge';
import 'codemirror/addon/merge/merge.css';
import 'codemirror/lib/codemirror.css';
import 'codemirror/theme/ttcn.css';
import DiffMatchPatch from 'diff-match-patch';
import React, { PureComponent } from 'react';
import styles from './index.less';

window.diff_match_patch = DiffMatchPatch;
window.DIFF_DELETE = -1;
window.DIFF_INSERT = 1;
window.DIFF_EQUAL = 0;
class Index extends PureComponent {
  constructor(props) {
    super(props);
    const {
      logsInfo: { information_type },
      formatMessage
    } = this.props;
    this.state = {
      tableKey: [], // 动态列
      tableListData: [], // 表格数据
      // 标题
      addAndDelTitle:
        information_type === 'information_add' ||
        information_type === 'information_adds'
          ? formatMessage({id:'auditEnterprise.tabs.Login_log.th.current'})
          : formatMessage({id:'auditEnterprise.tabs.Login_log.th.history'}),
      // 判断是表格还是列表
      listOrTable:
        information_type !== 'information_adds' &&
        information_type !== 'information_deletes',
      // 是否删除
      addOrDelete:
        information_type === 'information_deletes' ||
        information_type === 'information_delete',
      // 是否展示配置文件

      information_type
    };
    this.codeMirrorRefLeft = React.createRef();
    this.codeMirrorRefRight = React.createRef();
  }

  componentDidMount() {
    const { listOrTable, information_type } = this.state;
    !listOrTable && this.handleTableData(); // 处理表格数据
    const currentLogs = this.handleOptionLogs(); // 当前的日志
    // 展示有配置文件的
    listOrTable &&
      this.handleOptionCodeMirror().then(() => {
        const targetLeft = this.codeMirrorRefLeft.current;
        const targetRight = this.codeMirrorRefRight.current;
        // 编辑态
        const oldLogs =
          (currentLogs &&
            currentLogs.oldLogs &&
            currentLogs.oldLogs['配置文件'] &&
            currentLogs.oldLogs['配置文件'].replaceAll('\n', '')) ||
          '';
        const newLogs =
          (currentLogs &&
            currentLogs.newLogs &&
            currentLogs.newLogs['配置文件'] &&
            currentLogs.newLogs['配置文件'].replaceAll('\n', '')) ||
          '';
        //   新增配置文件
        targetLeft &&
          CodeMirrorComPonent.MergeView(targetLeft, {
            value:
              information_type !== 'information_edit'
                ? currentLogs['配置文件']
                  ? currentLogs['配置文件'].replaceAll('\\n', ' ')
                  : ''
                : oldLogs,
            // 左半边的代码
            origLeft: null,
            orig: information_type === 'information_edit' ? newLogs : '', // 右半边的代码
            lineNumbers: true,
            highlightDifferences: true,
            connect: 'align',
            mode: 'text/html',
            revertButtons: true, // 是否显示还原按钮
            readOnly: true // 只读 不可修改
          });
        //   删除配置文件
        targetRight &&
          CodeMirrorComPonent.MergeView(targetRight, {
            value: information_type === 'information_edit' ? oldLogs : '', // 左半边的代码
            origLeft: null,
            orig:
              information_type !== 'information_edit'
                ? currentLogs['配置文件']
                  ? currentLogs['配置文件'].replaceAll('\\n', ' ')
                  : ''
                : newLogs,
            lineNumbers: true,
            highlightDifferences: true,
            connect: 'align',
            mode: 'text/html',
            revertButtons: true, // 是否显示还原按钮
            readOnly: true // 只读 不可修改
          });
      });
  }
  // 处理表格数据
  handleTableData = () => {
    const {
      logsInfo: { new_information, old_information }
    } = this.props;
    // 匹批量删除和批量增加
    const newLogs = (new_information && JSON.parse(new_information)) || ''; // 新的
    const oldLogs = (old_information && JSON.parse(old_information)) || ''; // 旧的
    if (Array.isArray(newLogs) || Array.isArray(oldLogs)) {
      const batchAddandDele = newLogs || oldLogs || [];
      if (batchAddandDele.length !== 0) {
        const keys = Object.keys(batchAddandDele[0]);
        this.setState({
          tableListData: [...batchAddandDele],
          tableKey: [...keys]
        });
      }
    }
  };
  handleOk = () => {
    this.handleCancel();
  };
  handleCancel = () => {
    const { onCancel } = this.props;
    onCancel && onCancel();
  };
  handleOptionCodeMirror = () => {
    return new Promise(resolve => {
      resolve();
    });
  };
  // 处理不同情况的日志操作
  handleOptionLogs = () => {
    const { logsInfo } = this.props;
    if (!logsInfo) return;
    const { information_type, new_information, old_information } = logsInfo;
    switch (information_type) {
      case 'information_add':
        return (new_information && JSON.parse(new_information)) || '';
      case 'information_delete':
        return (old_information && JSON.parse(old_information)) || '';
      case 'information_edit':
        return {
          oldLogs: (old_information && JSON.parse(old_information)) || '',
          newLogs: (new_information && JSON.parse(new_information)) || ''
        };
      default:
        return null;
    }
  };
  // 处理当前的日志
  handleCurrentLogs = (data, type) => {
    if (!data) return;
    if (type !== 'information_edit') {
      const temp = [];
      for (const key in data) {
        temp.push({ key, value: data[key] });
      }
      return temp;
    }
    const circulationArr = [data.oldLogs, data.newLogs];
    const oldLogsArr = [];
    const newLogsArr = [];
    circulationArr.forEach((item, index) => {
      for (const key in item) {
        if (index === 0) {
          oldLogsArr.push({ key, value: item[key] });
        } else {
          newLogsArr.push({ key, value: item[key] });
        }
      }
    });
    return {
      oldLogsArr,
      newLogsArr
    };
  };
  render() {
    const {
      tableKey,
      tableListData,
      addAndDelTitle,
      listOrTable,
      addOrDelete,
      information_type
    } = this.state;
    const { formatMessage } = this.props;
    // 表格的列
    let columns = [];
    let columnsOld = [];
    let columnsNew = [];
    tableKey &&
      tableKey.length > 0 &&
      tableKey.forEach(item => {
        columns.push({
          title: item,
          dataIndex: item,
          key: item
        });
      });

    const currnetLogs =
      listOrTable &&
      this.handleCurrentLogs(this.handleOptionLogs(), information_type);
    if (information_type !== 'information_edit' && listOrTable) {
      currnetLogs.forEach(item => {
        if (Object.prototype.toString.call(item.value) === '[object Array]') {
          columns = [
            {
              title: formatMessage({id:'auditEnterprise.tabs.Login_log.th.key'}),
              dataIndex: '变量名',
              key: '1'
            },
            {
              title: formatMessage({id:'auditEnterprise.tabs.Login_log.th.value'}),
              dataIndex: '变量值',
              key: '2'
            }
          ];
        }
      });
    } else if (information_type === 'information_edit' && listOrTable) {
      for (const key in currnetLogs) {
        if (key === 'newLogsArr') {
          currnetLogs[key].forEach(item => {
            if (
              Object.prototype.toString.call(item.value) === '[object Array]'
            ) {
              columnsOld = [
                {
                  title: formatMessage({id:'auditEnterprise.tabs.Login_log.th.key'}),
                  dataIndex: '变量名',
                  key: '1'
                },
                {
                  title: formatMessage({id:'auditEnterprise.tabs.Login_log.th.value'}),
                  dataIndex: '变量值',
                  key: '2'
                }
              ];
            }
          });
        } else {
          currnetLogs[key].forEach(item => {
            if (
              Object.prototype.toString.call(item.value) === '[object Array]'
            ) {
              columnsNew = [
                {
                  title: 'KEY',
                  dataIndex: 'KEY',
                  key: '1'
                },
                {
                  title: 'VALUE',
                  dataIndex: 'VALUE',
                  key: '2'
                }
              ];
            }
          });
        }
      }
    }
    // 是否展示配置文件 只考虑列表状态
    const result = listOrTable && this.handleOptionLogs();
    const { newLogs = false, oldLogs = false } = result;
    return (
      <div>
        <Modal
          title={formatMessage({id:'auditEnterprise.tabs.operation_log.th.detail'})}
          visible
          width={information_type === 'information_edit' ? 1200 : 800}
          onOk={this.handleOk}
          onCancel={this.handleCancel}
        >
          <Row gutter={16}>
            {/* 非编辑态 */}
            {information_type !== 'information_edit' ? (
              <Col span={24}>
                <h3 style={{ paddingLeft: '0px' }}>{addAndDelTitle}</h3>
                <Card>
                  {/* 列表展示 */}
                  {listOrTable ? (
                    <div>
                      {currnetLogs &&
                        currnetLogs.length > 0 &&
                        currnetLogs.map(
                          (item, index) =>
                            item.key !== '配置文件' && (
                              <div
                                key={index}
                                style={{
                                  marginBottom: '16px',
                                  display: 'flex'
                                }}
                              >
                                <span
                                  style={{
                                    fontWeight: 800,
                                    marginRight: '12px'
                                  }}
                                >
                                  {item.key}:
                                </span>
                                <span
                                  className={
                                    addOrDelete
                                      ? `${styles.delete} ${styles.deleteTable}`
                                      : `${styles.add} ${styles.addTable}`
                                  }
                                  style={{ width: '240px' }}
                                >
                                  {Object.prototype.toString.call(
                                    item.value
                                  ) === '[object Array]' ? (
                                    <Table
                                      columns={columns}
                                      dataSource={item.value}
                                      pagination={false}
                                      bordered
                                    />
                                  ) : (
                                    item.value
                                  )}
                                </span>
                              </div>
                            )
                        )}
                    </div>
                  ) : (
                    // 表格展示
                    <div
                      className={
                        information_type === 'information_adds'
                          ? styles.addTable
                          : styles.deleteTable
                      }
                    >
                      <Table
                        columns={columns}
                        dataSource={tableListData}
                        pagination={false}
                        scroll={{ x: 'max-content' }}
                        bordered
                      />
                    </div>
                  )}
                  {/* 配置文件 */}
                  {listOrTable && !!result?.['配置文件'] && (
                    <div style={{}}>
                      <span
                        style={{
                          fontWeight: 800,
                          display: 'inline-block'
                        }}
                      >
                        {formatMessage({id:'auditEnterprise.tabs.Login_log.th.config_file'})}:
                      </span>
                      <div
                        ref={
                          addOrDelete
                            ? this.codeMirrorRefLeft
                            : this.codeMirrorRefRight
                        }
                        className={
                          addOrDelete
                            ? styles.containerLeft
                            : styles.containerRight
                        }
                      />
                    </div>
                  )}
                </Card>
              </Col>
            ) : (
              // 编辑态
              <>
                <Col span={12}>
                  <h3 style={{ paddingLeft: '12px' }}>{formatMessage({id:'auditEnterprise.tabs.Login_log.th.history'})}</h3>
                  <Card style={{ height: '400px', overflow: 'auto' }}>
                    {currnetLogs.oldLogsArr.map((item, index) => {
                      return (
                        item.key !== '配置文件' && (
                          <div
                            key={index}
                            style={{
                              marginBottom: '16px',
                              display: 'flex'
                            }}
                          >
                            <span
                              style={{ fontWeight: 800, marginRight: '12px' }}
                            >
                              {item.key}:
                            </span>
                            <span
                              className={`${styles.delete} ${styles.deleteTable}`}
                              style={{ width: '240px' }}
                            >
                              {Object.prototype.toString.call(item.value) ===
                              '[object Array]' ? (
                                <Table
                                  columns={columnsOld}
                                  dataSource={item.value}
                                  pagination={false}
                                  bordered
                                />
                              ) : (
                                item.value
                              )}
                            </span>
                          </div>
                        )
                      );
                    })}
                    {oldLogs && !!oldLogs?.['配置文件'] && (
                      <div>
                        <span
                          style={{
                            fontWeight: 800,
                            display: 'inline-block'
                          }}
                        >
                         {formatMessage({id:'auditEnterprise.tabs.Login_log.th.config_file'})}:
                        </span>
                        <div
                          ref={this.codeMirrorRefLeft}
                          className={styles.containerLeft}
                        />
                      </div>
                    )}
                  </Card>
                </Col>
                <Col span={12}>
                  <h3 style={{ paddingLeft: '12px' }}>{formatMessage({id:'auditEnterprise.tabs.Login_log.th.current'})}</h3>
                  <Card style={{ height: '400px', overflow: 'auto' }}>
                    {currnetLogs.newLogsArr.map((item, index) => {
                      return (
                        item.key !== '配置文件' && (
                          <div
                            key={index}
                            style={{
                              marginBottom: '16px',
                              display: 'flex'
                            }}
                          >
                            <span
                              style={{ fontWeight: 800, marginRight: '12px' }}
                            >
                              {item.key}:
                            </span>
                            <span
                              className={`${styles.add} ${styles.addTable}`}
                              style={{ width: '240px' }}
                            >
                              {Object.prototype.toString.call(item.value) ===
                              '[object Array]' ? (
                                <Table
                                  columns={columnsNew}
                                  dataSource={item.value}
                                  pagination={false}
                                  bordered
                                />
                              ) : (
                                item.value
                              )}
                            </span>
                          </div>
                        )
                      );
                    })}
                    {newLogs && !!newLogs?.['配置文件'] && (
                      <div>
                        <span
                          style={{
                            fontWeight: 800,
                            display: 'inline-block'
                          }}
                        >
                          {formatMessage({id:'auditEnterprise.tabs.Login_log.th.config_file'})}:
                        </span>
                        {/* 配置文件 */}
                        <div
                          ref={this.codeMirrorRefRight}
                          className={styles.containerRight}
                        />
                      </div>
                    )}
                  </Card>
                </Col>
              </>
            )}
          </Row>
        </Modal>
      </div>
    );
  }
}

export default Index;
