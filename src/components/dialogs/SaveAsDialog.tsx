import React, { useEffect, useState } from 'react';
import { Modal, Form, Input, Button, Space } from 'antd';

interface Props {
  open: boolean;
  onClose: () => void;
  onConfirm?: (name: string) => void;
  defaultName?: string;
  title?: string;
  label?: string;
  placeholder?: string;
}

const SaveAsDialog: React.FC<Props> = ({ open, onClose, onConfirm, defaultName, title, label, placeholder }) => {
  const [name, setName] = useState(defaultName ?? '');
  useEffect(() => { if (open) setName(defaultName ?? ''); }, [open, defaultName]);

  const submit = () => {
    if (!name.trim()) return;
    onConfirm?.(name.trim());
    onClose();
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={title ?? '另存为'}
      width={420}
      destroyOnClose
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" onClick={submit} disabled={!name.trim()}>确定</Button>
        </Space>
      }
    >
      <Form layout="vertical" size="small">
        <Form.Item label={label ?? '名称'}>
          <Input
            value={name}
            placeholder={placeholder}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            onPressEnter={submit}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
};

export default SaveAsDialog;
