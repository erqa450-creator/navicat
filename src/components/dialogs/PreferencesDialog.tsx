import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal, Tabs, Form, Switch, Select, InputNumber, Input, Radio, Card, Space, Button, Table, Tag, message
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { usePreferences, DEFAULT_PREFS, Preferences } from '../../store/preferences';

interface Props { open: boolean; onClose: () => void; }

/**
 * 偏好设置：左侧 Tabs，右侧 Form。
 *
 * - 「确定」按钮把整份草稿写入 store；
 * - 「取消」/ × 直接丢弃；
 * - 「应用」立刻提交但不关闭；
 * - 「恢复默认」一键重置整组偏好。
 */
const PreferencesDialog: React.FC<Props> = ({ open, onClose }) => {
  const stored = usePreferences();
  const update = usePreferences((s) => s.update);
  const reset = usePreferences((s) => s.reset);

  // 草稿：打开时从 store 拷贝一份；点确定 / 应用时提交
  const [draft, setDraft] = useState<Preferences>(() => clone(stored));

  useEffect(() => {
    if (open) setDraft(clone(stored));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const setSection = <K extends keyof Preferences>(key: K, patch: Partial<Preferences[K]>) =>
    setDraft((d) => ({ ...d, [key]: { ...(d[key] as object), ...(patch as object) } as Preferences[K] }));

  const apply = () => {
    update('general', draft.general);
    update('editor', draft.editor);
    update('records', draft.records);
    update('theme', draft.theme);
    update('autosave', draft.autosave);
    update('env', draft.env);
    update('shortcut', draft.shortcut);
  };

  const onOk = () => {
    apply();
    message.success('偏好已保存');
    onClose();
  };

  const onApply = () => {
    apply();
    message.success('已应用');
  };

  const onResetAll = () => {
    Modal.confirm({
      title: '恢复默认值？',
      content: '将丢弃当前所有偏好设置，恢复为出厂默认。',
      okType: 'danger',
      okText: '恢复',
      onOk: () => {
        reset();
        setDraft(clone(DEFAULT_PREFS));
        message.success('已恢复默认');
      }
    });
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="选项 / 偏好设置"
      width={820}
      destroyOnClose
      footer={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={onResetAll}>恢复默认</Button>
          <span style={{ flex: 1 }} />
          <Button onClick={onClose}>取消</Button>
          <Button onClick={onApply}>应用</Button>
          <Button type="primary" onClick={onOk}>确定</Button>
        </Space>
      }
    >
      <Tabs
        tabPosition="left"
        size="small"
        style={{ minHeight: 480 }}
        items={[
          {
            key: 'general', label: '常规',
            children: <GeneralSection value={draft.general} onChange={(p) => setSection('general', p)} />
          },
          {
            key: 'editor', label: '编辑器',
            children: <EditorSection value={draft.editor} onChange={(p) => setSection('editor', p)} />
          },
          {
            key: 'records', label: '记录 / 网格',
            children: <RecordsSection value={draft.records} onChange={(p) => setSection('records', p)} />
          },
          {
            key: 'theme', label: '外观',
            children: <ThemeSection value={draft.theme} onChange={(p) => setSection('theme', p)} />
          },
          {
            key: 'autosave', label: '自动恢复',
            children: <AutoSaveSection value={draft.autosave} onChange={(p) => setSection('autosave', p)} />
          },
          {
            key: 'env', label: '环境',
            children: <EnvSection value={draft.env} onChange={(p) => setSection('env', p)} />
          },
          {
            key: 'shortcut', label: '快捷键',
            children: <ShortcutSection value={draft.shortcut.bindings} onChange={(b) => setSection('shortcut', { bindings: b })} />
          }
        ]}
      />
    </Modal>
  );
};

// ====================== Sections ======================

const GeneralSection: React.FC<{
  value: Preferences['general']; onChange: (p: Partial<Preferences['general']>) => void;
}> = ({ value, onChange }) => (
  <Form size="small" layout="vertical">
    <Form.Item label="语言">
      <Select
        value={value.language}
        onChange={(language) => onChange({ language })}
        options={[
          { value: 'zh-CN', label: '简体中文' },
          { value: 'en', label: 'English' },
          { value: 'ja', label: '日本語' }
        ]}
      />
    </Form.Item>
    <Form.Item label="启动时打开欢迎页" valuePropName="checked">
      <Switch checked={value.showWelcomeOnStartup} onChange={(showWelcomeOnStartup) => onChange({ showWelcomeOnStartup })} />
    </Form.Item>
    <Form.Item label="自动检查更新" valuePropName="checked">
      <Switch checked={value.autoCheckUpdate} onChange={(autoCheckUpdate) => onChange({ autoCheckUpdate })} />
    </Form.Item>
    <Form.Item label="使用系统标题栏" valuePropName="checked" tooltip="切换需要重启应用">
      <Switch checked={value.useSystemTitleBar} onChange={(useSystemTitleBar) => onChange({ useSystemTitleBar })} />
    </Form.Item>
  </Form>
);

const EditorSection: React.FC<{
  value: Preferences['editor']; onChange: (p: Partial<Preferences['editor']>) => void;
}> = ({ value, onChange }) => (
  <Form size="small" layout="vertical">
    <Form.Item label="字体" tooltip="支持逗号分隔的回退列表">
      <Input value={value.fontFamily} onChange={(e) => onChange({ fontFamily: e.target.value })} />
    </Form.Item>
    <Form.Item label="字号">
      <InputNumber min={9} max={28} value={value.fontSize} onChange={(v) => onChange({ fontSize: typeof v === 'number' ? v : 13 })} />
    </Form.Item>
    <Form.Item label="制表符宽度">
      <InputNumber min={1} max={8} value={value.tabSize} onChange={(v) => onChange({ tabSize: typeof v === 'number' ? v : 2 })} />
    </Form.Item>
    <Form.Item label="自动完成" valuePropName="checked">
      <Switch checked={value.autoCompletion} onChange={(autoCompletion) => onChange({ autoCompletion })} />
    </Form.Item>
    <Form.Item label="显示行号" valuePropName="checked">
      <Switch checked={value.showLineNumbers} onChange={(showLineNumbers) => onChange({ showLineNumbers })} />
    </Form.Item>
    <Form.Item label="自动换行" valuePropName="checked">
      <Switch checked={value.wordWrap} onChange={(wordWrap) => onChange({ wordWrap })} />
    </Form.Item>
  </Form>
);

const RecordsSection: React.FC<{
  value: Preferences['records']; onChange: (p: Partial<Preferences['records']>) => void;
}> = ({ value, onChange }) => (
  <Form size="small" layout="vertical">
    <Form.Item label="网格每页行数">
      <InputNumber min={50} max={20000} step={50} value={value.pageSize} onChange={(v) => onChange({ pageSize: typeof v === 'number' ? v : 200 })} />
    </Form.Item>
    <Form.Item label="自动刷新间隔(秒) — 0 关闭">
      <InputNumber min={0} max={3600} value={value.autoRefreshSec} onChange={(v) => onChange({ autoRefreshSec: typeof v === 'number' ? v : 0 })} />
    </Form.Item>
    <Form.Item label="编辑提交前确认" valuePropName="checked">
      <Switch checked={value.confirmEdit} onChange={(confirmEdit) => onChange({ confirmEdit })} />
    </Form.Item>
  </Form>
);

const ThemeSection: React.FC<{
  value: Preferences['theme']; onChange: (p: Partial<Preferences['theme']>) => void;
}> = ({ value, onChange }) => (
  <Form size="small" layout="vertical">
    <Form.Item label="主题">
      <Radio.Group value={value.mode} onChange={(e) => onChange({ mode: e.target.value })}>
        <Radio value="light">浅色</Radio>
        <Radio value="dark">深色</Radio>
        <Radio value="auto">跟随系统</Radio>
      </Radio.Group>
    </Form.Item>
    <Form.Item label="主色调">
      <Space>
        <Input
          type="color"
          value={value.primaryColor}
          onChange={(e) => onChange({ primaryColor: e.target.value })}
          style={{ width: 80, padding: 0 }}
        />
        <Input
          value={value.primaryColor}
          onChange={(e) => onChange({ primaryColor: e.target.value })}
          style={{ width: 110 }}
        />
        <span style={{ color: 'var(--nv-text-muted)', fontSize: 12 }}>
          通过 CSS 变量 --nv-brand 实时生效
        </span>
      </Space>
    </Form.Item>
  </Form>
);

const AutoSaveSection: React.FC<{
  value: Preferences['autosave']; onChange: (p: Partial<Preferences['autosave']>) => void;
}> = ({ value, onChange }) => (
  <Form size="small" layout="vertical">
    <Form.Item label="自动保存间隔（秒）— 0 关闭" tooltip="查询、模型等编辑器会每隔该秒数自动保存到本地草稿">
      <InputNumber min={0} max={3600} value={value.intervalSec} onChange={(v) => onChange({ intervalSec: typeof v === 'number' ? v : 0 })} />
    </Form.Item>
    <Card size="small" style={{ background: 'var(--nv-bg-surface)' }}>
      <span style={{ color: 'var(--nv-text-muted)', fontSize: 12 }}>
        说明：未保存的草稿会写入 userdata/queries.json 中独立条目。
      </span>
    </Card>
  </Form>
);

const EnvSection: React.FC<{
  value: Preferences['env']; onChange: (p: Partial<Preferences['env']>) => void;
}> = ({ value, onChange }) => (
  <Form size="small" layout="vertical">
    <Form.Item label="MySQL 客户端路径" tooltip="供命令行界面使用">
      <Input value={value.mysqlPath} onChange={(e) => onChange({ mysqlPath: e.target.value })} placeholder="例如 C:\\mysql\\bin\\mysql.exe" />
    </Form.Item>
    <Form.Item label="PostgreSQL 客户端路径">
      <Input value={value.pgPath} onChange={(e) => onChange({ pgPath: e.target.value })} placeholder="例如 C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe" />
    </Form.Item>
  </Form>
);

const ShortcutSection: React.FC<{
  value: Record<string, string>;
  onChange: (b: Record<string, string>) => void;
}> = ({ value, onChange }) => {
  const labels = useMemo<Record<string, string>>(() => ({
    'query.run': '运行当前查询',
    'query.runAll': '运行整个脚本（多语句）',
    'query.runSelection': '运行选中查询',
    'query.stop': '停止运行',
    'query.new': '新建查询',
    'tab.close': '关闭当前标签',
    'tab.next': '切换到下一个标签',
    'tab.prev': '切换到上一个标签',
    'connection.refresh': '刷新当前连接',
    'cli.open': '打开命令行界面',
    'sidebar.toggle': '切换导航窗格',
    'preferences.open': '打开偏好设置'
  }), []);

  return (
    <>
      <Card size="small" style={{ marginBottom: 8 }}>
        <span style={{ color: 'var(--nv-text-muted)', fontSize: 12 }}>
          快捷键定义保存在偏好里，此处可查看 / 修改键名（仅作记录；改键后通常需要重启窗口生效）。
        </span>
      </Card>
      <Table
        size="small" bordered pagination={false} sticky
        scroll={{ y: 360 }}
        columns={[
          { title: '动作', dataIndex: 'id', width: 200, render: (id: string) => <span>{labels[id] ?? id}<div style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>{id}</div></span> },
          {
            title: '快捷键',
            dataIndex: 'binding',
            render: (binding: string, r: { id: string }) => (
              <Input
                size="small"
                value={binding}
                onChange={(e) => onChange({ ...value, [r.id]: e.target.value })}
                style={{ width: 180, fontFamily: 'Consolas, monospace' }}
              />
            )
          },
          {
            title: '默认', width: 130,
            render: (_v, r: { id: string }) => <Tag>{DEFAULT_PREFS.shortcut.bindings[r.id] ?? '-'}</Tag>
          }
        ]}
        dataSource={Object.entries(value).map(([id, binding]) => ({ key: id, id, binding }))}
      />
    </>
  );
};

// ====================== utils ======================

function clone(p: Preferences): Preferences {
  return {
    general: { ...p.general },
    editor: { ...p.editor },
    records: { ...p.records },
    theme: { ...p.theme },
    autosave: { ...p.autosave },
    env: { ...p.env },
    shortcut: { bindings: { ...p.shortcut.bindings } }
  };
}

export default PreferencesDialog;
