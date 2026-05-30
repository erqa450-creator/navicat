import React, { useMemo, useState } from 'react';
import { Modal, Input, Table, Tag, Tooltip, Button, Space, Popconfirm, message } from 'antd';
import { SearchOutlined, FolderOpenOutlined, EditOutlined, DeleteOutlined } from '@ant-design/icons';
import { useSavedQueries, type SavedQuery } from '../../store/savedQueries';

interface Props {
  open: boolean;
  onClose: () => void;
  onPick: (q: SavedQuery) => void;
}

const fmt = (iso: string) => {
  try { return iso.replace('T', ' ').slice(0, 19); }
  catch { return iso; }
};

const OpenQueryDialog: React.FC<Props> = ({ open, onClose, onPick }) => {
  const list = useSavedQueries((s) => s.list);
  const remove = useSavedQueries((s) => s.remove);
  const rename = useSavedQueries((s) => s.rename);
  const hasName = useSavedQueries((s) => s.hasName);
  const [keyword, setKeyword] = useState('');
  const [renaming, setRenaming] = useState<SavedQuery | null>(null);
  const [renameVal, setRenameVal] = useState('');

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return list;
    return list.filter((q) =>
      q.name.toLowerCase().includes(k)
      || q.content.toLowerCase().includes(k)
      || (q.connection ?? '').toLowerCase().includes(k)
      || (q.database ?? '').toLowerCase().includes(k)
    );
  }, [list, keyword]);

  const submitRename = () => {
    if (!renaming) return;
    const v = renameVal.trim();
    if (!v) { message.error('名称不能为空'); return; }
    if (v === renaming.name) { setRenaming(null); return; }
    if (hasName(v, renaming.id)) { message.error('已存在同名查询'); return; }
    rename(renaming.id, v);
    setRenaming(null);
    message.success('已重命名');
  };

  return (
    <>
      <Modal
        open={open}
        onCancel={onClose}
        title="打开已保存的查询"
        width={760}
        footer={<Button onClick={onClose}>关闭</Button>}
        destroyOnClose
      >
        <Input
          allowClear
          placeholder="按名称 / 内容 / 连接 / 库筛选"
          prefix={<SearchOutlined />}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ marginBottom: 12 }}
        />
        <Table
          size="small" bordered pagination={{ pageSize: 8, hideOnSinglePage: true }}
          dataSource={filtered.map((q) => ({ ...q, key: q.id }))}
          locale={{ emptyText: list.length === 0 ? '尚未保存任何查询' : '无匹配' }}
          columns={[
            {
              title: '名称', dataIndex: 'name', width: 220,
              render: (v: string, r: SavedQuery) => (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
                  onDoubleClick={() => { onPick(r); onClose(); }}>
                  <FolderOpenOutlined style={{ color: 'var(--nv-brand)' }} />
                  <strong>{v}</strong>
                </span>
              )
            },
            {
              title: '关联', width: 180,
              render: (_v: any, r: SavedQuery) => (
                <Space size={4} wrap>
                  {r.connection && <Tag color="blue">{r.connection}</Tag>}
                  {r.database && <Tag color="green">{r.database}</Tag>}
                  {!r.connection && !r.database && <span className="muted">—</span>}
                </Space>
              )
            },
            {
              title: '更新时间', dataIndex: 'updatedAt', width: 160,
              render: (v: string) => <span style={{ fontSize: 11 }}>{fmt(v)}</span>
            },
            {
              title: '内容预览', dataIndex: 'content', ellipsis: true,
              render: (v: string) => (
                <span style={{ fontFamily: 'Consolas, monospace', fontSize: 11, color: 'var(--nv-text-secondary)' }}>
                  {v.replace(/\s+/g, ' ').slice(0, 90)}{v.length > 90 ? '…' : ''}
                </span>
              )
            },
            {
              title: '', width: 110,
              render: (_v: any, r: SavedQuery) => (
                <Space size={4}>
                  <Tooltip title="打开">
                    <Button size="small" type="text" icon={<FolderOpenOutlined />} onClick={() => { onPick(r); onClose(); }} />
                  </Tooltip>
                  <Tooltip title="重命名">
                    <Button size="small" type="text" icon={<EditOutlined />}
                      onClick={() => { setRenaming(r); setRenameVal(r.name); }} />
                  </Tooltip>
                  <Popconfirm title={`确认删除 "${r.name}"？`} okText="删除" cancelText="取消"
                    onConfirm={() => { remove(r.id); message.success('已删除'); }}>
                    <Tooltip title="删除"><Button size="small" type="text" danger icon={<DeleteOutlined />} /></Tooltip>
                  </Popconfirm>
                </Space>
              )
            }
          ]}
        />
      </Modal>

      <Modal
        open={!!renaming}
        title="重命名查询"
        onCancel={() => setRenaming(null)}
        onOk={submitRename}
        okText="确定" cancelText="取消"
        width={420}
        destroyOnClose
      >
        <Input value={renameVal} autoFocus onChange={(e) => setRenameVal(e.target.value)} onPressEnter={submitRename} />
      </Modal>
    </>
  );
};

export default OpenQueryDialog;
