import React from 'react';
import { Modal, Typography } from 'antd';

interface Props { open: boolean; onClose: () => void; }

const AboutDialog: React.FC<Props> = ({ open, onClose }) => (
  <Modal open={open} onCancel={onClose} onOk={onClose} title="关于" width={420}>
    <div style={{ textAlign: 'center', padding: 16 }}>
      <div style={{ fontSize: 28, fontWeight: 700, color: '#1f6feb' }}>Navicat Premium 16</div>
      <div style={{ marginTop: 4, color: '#666' }}>UI 仿真版 · 0.1.0</div>
      <Typography.Paragraph style={{ marginTop: 16, fontSize: 12, color: '#888' }}>
        本应用为 UI 布局演示，未连接真实数据库。<br />
        基于 Electron + React + TypeScript + Ant Design。
      </Typography.Paragraph>
    </div>
  </Modal>
);

export default AboutDialog;
