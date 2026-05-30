import React, { useState } from 'react';
import { Modal, Input, Button, Space, Table, message, Tag, Popconfirm, Select } from 'antd';
import { PlusOutlined, DeleteOutlined } from '@ant-design/icons';
import { useGroups } from '../../store/groups';
import { useConnections } from '../../store/connections';

interface Props { open: boolean; onClose: () => void; }

const GroupManageDialog: React.FC<Props> = ({ open, onClose }) => {
  const { groups, assign, addGroup, renameGroup, removeGroup, assignConnection } = useGroups();
  const connections = useConnections((s) => s.connections);
  const [newName, setNewName] = useState('');

  return (
    <Modal
      open={open} onCancel={onClose}
      title="管理连接组"
      width={680}
      footer={<Button type="primary" onClick={onClose}>完成</Button>}
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Space>
          <Input
            placeholder="新组名" value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onPressEnter={() => { addGroup(newName); setNewName(''); }}
            style={{ width: 220 }}
          />
          <Button type="primary" icon={<PlusOutlined />}
            onClick={() => { if (newName.trim()) { addGroup(newName); setNewName(''); message.success(`组 "${newName}" 已创建`); } }}>
            添加组
          </Button>
        </Space>

        <div style={{ marginTop: 8, fontWeight: 600 }}>已有的组 ({groups.length})</div>
        <Table size="small" bordered pagination={false}
          dataSource={groups.map((g, i) => ({ key: i, name: g, count: Object.values(assign).filter((v) => v === g).length }))}
          columns={[
            {
              title: '组名', dataIndex: 'name',
              render: (v: string) => (
                <Input size="small" defaultValue={v} variant="borderless"
                  onPressEnter={(e) => { renameGroup(v, (e.target as HTMLInputElement).value); message.success('已重命名'); }} />
              )
            },
            { title: '连接数', dataIndex: 'count', width: 100 },
            {
              title: '操作', width: 80,
              render: (_, r) => (
                <Popconfirm title={`删除组 "${r.name}"？`} onConfirm={() => removeGroup(r.name)}>
                  <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              )
            }
          ]}
          locale={{ emptyText: '暂无组' }}
        />

        <div style={{ marginTop: 16, fontWeight: 600 }}>连接分组分配</div>
        <Table size="small" bordered pagination={false}
          dataSource={connections.map((c) => ({ key: c.name, conn: c.name, type: c.type, group: assign[c.name] ?? null }))}
          columns={[
            { title: '连接', dataIndex: 'conn' },
            { title: '类型', dataIndex: 'type', width: 100, render: (v) => <Tag>{v}</Tag> },
            {
              title: '所在组', dataIndex: 'group', width: 200,
              render: (v: string | null, r) => (
                <Select size="small" style={{ width: '100%' }} value={v ?? undefined}
                  onChange={(val) => assignConnection(r.conn, val ?? null)}
                  allowClear placeholder="(未分组)"
                  options={groups.map((g) => ({ value: g }))}
                />
              )
            }
          ]}
          locale={{ emptyText: '暂无连接' }}
        />
      </Space>
    </Modal>
  );
};

export default GroupManageDialog;
