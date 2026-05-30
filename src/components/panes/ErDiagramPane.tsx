import React from 'react';
import { Tooltip } from 'antd';
import {
  ZoomInOutlined,
  ZoomOutOutlined,
  FullscreenOutlined,
  ExportOutlined,
  PlusOutlined,
  CommentOutlined
} from '@ant-design/icons';
import type { WorkTab } from '../../store/workspace';

const ErDiagramPane: React.FC<{ tab?: WorkTab }> = () => {
  const tables = [
    { name: 'users', x: 60, y: 60, fields: ['id', 'username', 'email', 'status', 'created_at'], pks: [0] },
    { name: 'orders', x: 360, y: 60, fields: ['order_id', 'user_id', 'amount', 'status', 'created_at'], pks: [0] },
    { name: 'products', x: 660, y: 60, fields: ['product_id', 'name', 'price', 'stock'], pks: [0] },
    { name: 'order_items', x: 360, y: 280, fields: ['id', 'order_id', 'product_id', 'qty', 'price'], pks: [0] }
  ];

  return (
    <div className="flex-col" style={{ height: '100%' }}>
      <div className="sub-tabs">
        <div className="sub-tab active">ER 图表</div>
      </div>

      <div className="designer-toolbar">
        <Tooltip title="放大"><span className="act-btn"><ZoomInOutlined />放大</span></Tooltip>
        <Tooltip title="缩小"><span className="act-btn"><ZoomOutOutlined />缩小</span></Tooltip>
        <Tooltip title="适应屏幕"><span className="act-btn"><FullscreenOutlined />适应</span></Tooltip>
        <span className="act-divider" />
        <Tooltip title="添加表"><span className="act-btn"><PlusOutlined />添加表</span></Tooltip>
        <Tooltip title="添加备注"><span className="act-btn"><CommentOutlined />备注</span></Tooltip>
        <Tooltip title="自动布局"><span className="act-btn">自动布局</span></Tooltip>
        <span className="act-divider" />
        <Tooltip title="导出图片"><span className="act-btn"><ExportOutlined />导出</span></Tooltip>
      </div>

      <div style={{ flex: 1, overflow: 'auto', background: '#f7f8fa', position: 'relative' }}>
        <svg width="1200" height="700">
          <defs>
            <marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto">
              <path d="M0,0 L0,6 L8,3 z" fill="#3782c8" />
            </marker>
          </defs>
          <line x1="280" y1="120" x2="360" y2="120" stroke="#3782c8" strokeWidth="1.5" markerEnd="url(#arrow)" />
          <line x1="580" y1="120" x2="660" y2="120" stroke="#3782c8" strokeWidth="1.5" markerEnd="url(#arrow)" />
          <line x1="460" y1="220" x2="460" y2="280" stroke="#3782c8" strokeWidth="1.5" markerEnd="url(#arrow)" />

          {tables.map((t) => (
            <g key={t.name} transform={`translate(${t.x},${t.y})`}>
              <rect width="220" height={28 + t.fields.length * 22} rx="4" fill="#fff" stroke="#bcc1c8" />
              <rect width="220" height="28" rx="4" fill="#3782c8" />
              <text x="10" y="19" fill="#fff" fontSize="13" fontWeight="600">{t.name}</text>
              {t.fields.map((f, i) => (
                <g key={i}>
                  <line x1="0" y1={28 + i * 22} x2="220" y2={28 + i * 22} stroke="#eef0f3" />
                  <text x="10" y={28 + i * 22 + 15} fontSize="12" fill="#2c2e31">
                    {t.pks.includes(i) ? '🔑 ' : ''}{f}
                  </text>
                </g>
              ))}
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
};

export default ErDiagramPane;
