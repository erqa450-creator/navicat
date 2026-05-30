import React from 'react';

/** 简化版 MySQL 海豚图标，作为连接节点 */
export const DolphinIcon: React.FC<{ color?: string; size?: number }> = ({ color = '#3aa55a', size = 13 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" style={{ verticalAlign: 'middle' }}>
    <path
      d="M2 7C3 5 5 3.5 7.5 3.5c2 0 3.5 1 4.5 2.5.5-.5 1.2-.8 2-.8-.5 1-1 1.7-1.5 2.3.3.6.5 1.3.5 2 0 2.5-2.2 4.5-5 4.5C5 14 3 12 2.5 9.5c-.4 0-.7-.2-1-.5.6-.3 1-.7 1.2-1.2-.5-.2-.8-.5-1-.8.4 0 .8 0 1.3-.2-.3-.3-.5-.6-.6-1 .5.1 1 .2 1.6.2"
      fill={color}
    />
    <circle cx="11" cy="7" r="0.7" fill="#fff" />
  </svg>
);

export default DolphinIcon;
