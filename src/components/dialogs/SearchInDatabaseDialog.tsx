import React, { useState } from 'react';
import { Modal, Input, Button, Space, Table, Tabs, Checkbox, Tag, message, Spin } from 'antd';
import { SearchOutlined, LoadingOutlined } from '@ant-design/icons';
import { searchInDatabase } from '../../services/dbService';
import { useWorkspace } from '../../store/workspace';

interface Props {
  open: boolean;
  onClose: () => void;
  connection?: string;
  database?: string;
}

const SearchInDatabaseDialog: React.FC<Props> = ({ open, onClose, connection, database }) => {
  const [keyword, setKeyword] = useState('');
  const [searchObjectNames, setSearchObjectNames] = useState(true);
  const [searchData, setSearchData] = useState(true);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [objects, setObjects] = useState<any[]>([]);
  const [rows, setRows] = useState<any[]>([]);
  const openTab = useWorkspace((s) => s.openTab);

  const search = async () => {
    if (!connection || !database) { message.error('未指定数据库'); return; }
    if (!keyword.trim()) { message.warning('请输入关键字'); return; }
    setLoading(true);
    try {
      const r = await searchInDatabase(connection, database, keyword.trim(), { searchObjectNames, searchData, caseSensitive });
      setObjects(r.objects);
      setRows(r.rows);
      message.success(`找到 ${r.objects.length} 个对象, ${r.rows.length} 行匹配`);
    } catch (e: any) {
      message.error(`搜索失败: ${e.message ?? e}`);
    } finally {
      setLoading(false);
    }
  };

  const openTable = (table: string) => {
    if (!connection || !database) return;
    openTab({
      key: `data:${connection}:${database}:${table}`,
      title: `${table} @${database}`,
      kind: 'data-grid',
      connection, database, object: table
    });
    onClose();
  };

  return (
    <Modal
      open={open} onCancel={onClose}
      title={`在数据库 ${database ?? ''} 中查找`}
      width={760}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Space>
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onPressEnter={search}
            placeholder="输入关键字..."
            prefix={<SearchOutlined />}
            style={{ width: 320 }}
            autoFocus
          />
          <Button type="primary" loading={loading} onClick={search}>查找</Button>
        </Space>
        <Space>
          <Checkbox checked={searchObjectNames} onChange={(e) => setSearchObjectNames(e.target.checked)}>对象名（表/列）</Checkbox>
          <Checkbox checked={searchData} onChange={(e) => setSearchData(e.target.checked)}>表数据（文本字段）</Checkbox>
          <Checkbox checked={caseSensitive} onChange={(e) => setCaseSensitive(e.target.checked)}>区分大小写</Checkbox>
        </Space>
      </Space>

      <Spin spinning={loading} indicator={<LoadingOutlined spin />}>
        <Tabs
          style={{ marginTop: 12 }}
          items={[
            {
              key: 'obj',
              label: `对象 (${objects.length})`,
              children: (
                <Table
                  size="small" bordered pagination={false}
                  scroll={{ y: 320 }}
                  columns={[
                    { title: '类型', dataIndex: 'type', width: 80, render: (v) => <Tag color={v === 'table' ? 'blue' : 'green'}>{v}</Tag> },
                    { title: '所在表', dataIndex: 'table', width: 180 },
                    { title: '匹配名', dataIndex: 'name' },
                    {
                      title: '操作', width: 80, render: (_, r) => (
                        <a onClick={() => r.table && openTable(r.table)}>打开</a>
                      )
                    }
                  ]}
                  dataSource={objects.map((o, i) => ({ key: i, ...o }))}
                />
              )
            },
            {
              key: 'row',
              label: `数据 (${rows.length})`,
              children: (
                <Table
                  size="small" bordered pagination={{ pageSize: 50 }}
                  scroll={{ y: 320 }}
                  columns={[
                    { title: '表', dataIndex: 'table', width: 180 },
                    { title: '字段', dataIndex: 'column', width: 140 },
                    { title: '匹配值', dataIndex: 'value', ellipsis: true },
                    {
                      title: '操作', width: 80, render: (_, r) => (
                        <a onClick={() => r.table && openTable(r.table)}>打开</a>
                      )
                    }
                  ]}
                  dataSource={rows.map((o, i) => ({ key: i, ...o }))}
                />
              )
            }
          ]}
        />
      </Spin>
    </Modal>
  );
};

export default SearchInDatabaseDialog;
