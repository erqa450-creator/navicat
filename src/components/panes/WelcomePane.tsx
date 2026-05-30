import React from 'react';

const WelcomePane: React.FC = () => {
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fff', color: 'var(--nv-text-muted)' }}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: 48, marginBottom: 12 }}>🐬</div>
        <div style={{ fontSize: 14, marginBottom: 6 }}>Navicat Premium 16</div>
        <div style={{ fontSize: 12 }}>从左侧连接树中选择一个对象开始</div>
      </div>
    </div>
  );
};

export default WelcomePane;
