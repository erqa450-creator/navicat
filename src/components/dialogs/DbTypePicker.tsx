import React, { useMemo, useState } from 'react';
import { Input, Tag, Tooltip } from 'antd';
import { SearchOutlined, CheckCircleFilled, StopOutlined } from '@ant-design/icons';
import { DB_TYPES, DbTypeInfo, SupportLevel, CloudVendor } from '../../data/dbTypes';

interface Props {
  value?: string;
  onChange: (key: string) => void;
}

const FILTERS: { key: 'all' | SupportLevel | 'cloud' | 'nosql' | 'analytics'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'complete', label: '完全支持' },
  { key: 'basic', label: '基本支持' },
  { key: 'unsupported', label: '暂不支持' },
  { key: 'cloud', label: '云数据库' },
  { key: 'nosql', label: 'NoSQL' },
  { key: 'analytics', label: '分析 / 数仓' }
];

/** 云厂商筛选；选中后只展示该厂商的数据库卡片 */
const VENDOR_FILTERS: { key: NonNullable<CloudVendor>; label: string; brand: string }[] = [
  { key: 'aliyun', label: '阿里云', brand: '#ff6a00' },
  { key: 'tencent', label: '腾讯云', brand: '#00a4ff' },
  { key: 'aws', label: 'AWS', brand: '#ff9900' },
  { key: 'azure', label: 'Azure', brand: '#0078d4' },
  { key: 'gcp', label: 'GCP', brand: '#4285f4' },
  { key: 'oracle', label: 'Oracle Cloud', brand: '#c74634' }
];

const VENDOR_LABEL: Record<NonNullable<CloudVendor>, string> = {
  aliyun: '阿里云',
  tencent: '腾讯云',
  aws: 'AWS',
  azure: 'Azure',
  gcp: 'GCP',
  oracle: 'Oracle Cloud'
};

const VENDOR_BRAND: Record<NonNullable<CloudVendor>, string> = {
  aliyun: '#ff6a00',
  tencent: '#00a4ff',
  aws: '#ff9900',
  azure: '#0078d4',
  gcp: '#4285f4',
  oracle: '#c74634'
};

const DbTypePicker: React.FC<Props> = ({ value, onChange }) => {
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<typeof FILTERS[number]['key']>('all');
  const [vendorFilter, setVendorFilter] = useState<NonNullable<CloudVendor> | null>(null);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return DB_TYPES.filter((d) => {
      if (filter === 'complete' || filter === 'basic' || filter === 'unsupported') {
        if (d.support !== filter) return false;
      } else if (filter === 'cloud' || filter === 'nosql' || filter === 'analytics') {
        if (d.category !== filter) return false;
      }
      if (vendorFilter && d.vendor !== vendorFilter) return false;
      if (kw && !d.name.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [keyword, filter, vendorFilter]);

  const grouped = useMemo(() => {
    const complete = filtered.filter((d) => d.support === 'complete');
    const basic = filtered.filter((d) => d.support === 'basic');
    const unsupported = filtered.filter((d) => d.support === 'unsupported');
    return { complete, basic, unsupported };
  }, [filtered]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* 顶部搜索 + 筛选 */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '0 0 12px',
        borderBottom: '1px solid var(--nv-border-subtle)',
        marginBottom: 8,
        flexWrap: 'wrap'
      }}>
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined style={{ color: 'var(--nv-text-muted)' }} />}
          placeholder="搜索数据库类型 (如 MySQL, 阿里云, 腾讯云, Mongo...)"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 280 }}
        />
        <div style={{ display: 'flex', gap: 4, marginLeft: 8, flexWrap: 'wrap' }}>
          {FILTERS.map((f) => (
            <Tag.CheckableTag
              key={f.key}
              checked={filter === f.key}
              onChange={() => setFilter(f.key)}
              style={{ fontSize: 11.5, padding: '2px 10px', borderRadius: 12 }}
            >
              {f.label}
            </Tag.CheckableTag>
          ))}
        </div>
        <span style={{ marginLeft: 'auto', color: 'var(--nv-text-muted)', fontSize: 11 }}>
          {filtered.length} 项
        </span>

        {/* 第二行：云厂商筛选；放在新行避免和上面挤在一起 */}
        <div style={{
          flexBasis: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          paddingTop: 4
        }}>
          <span style={{ fontSize: 11, color: 'var(--nv-text-muted)', marginRight: 4 }}>云厂商:</span>
          <Tag.CheckableTag
            checked={vendorFilter === null}
            onChange={() => setVendorFilter(null)}
            style={{ fontSize: 11.5, padding: '2px 10px', borderRadius: 12 }}
          >
            不限
          </Tag.CheckableTag>
          {VENDOR_FILTERS.map((v) => (
            <Tag.CheckableTag
              key={v.key}
              checked={vendorFilter === v.key}
              onChange={() => setVendorFilter(vendorFilter === v.key ? null : v.key)}
              style={{
                fontSize: 11.5,
                padding: '2px 10px',
                borderRadius: 12,
                ...(vendorFilter === v.key ? { background: v.brand, color: '#fff' } : {})
              }}
            >
              {v.label}
            </Tag.CheckableTag>
          ))}
        </div>
      </div>

      {/* 卡片网格 */}
      <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
        {grouped.complete.length > 0 && (
          <Section title="完全支持" count={grouped.complete.length} note="原生驱动，功能完整">
            <Grid items={grouped.complete} value={value} onChange={onChange} />
          </Section>
        )}
        {grouped.basic.length > 0 && (
          <Section title="基本支持" count={grouped.basic.length} note="复用兼容协议驱动，部分高级功能受限">
            <Grid items={grouped.basic} value={value} onChange={onChange} />
          </Section>
        )}
        {grouped.unsupported.length > 0 && (
          <Section title="暂不支持" count={grouped.unsupported.length} note="尚未集成驱动，仅作为列表展示">
            <Grid items={grouped.unsupported} value={value} onChange={onChange} />
          </Section>
        )}
        {filtered.length === 0 && (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--nv-text-muted)' }}>
            没有匹配的数据库类型
          </div>
        )}
      </div>
    </div>
  );
};

const Section: React.FC<{ title: string; count: number; note?: string; children: React.ReactNode }> = ({ title, count, note, children }) => (
  <div style={{ marginBottom: 16 }}>
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      padding: '4px 2px 8px',
      fontSize: 12,
      color: 'var(--nv-text-secondary)'
    }}>
      <span style={{ fontWeight: 600, color: 'var(--nv-text-primary)' }}>{title}</span>
      <span style={{
        background: 'var(--nv-bg-strip)',
        padding: '0 6px',
        borderRadius: 8,
        fontSize: 10
      }}>{count}</span>
      {note && <span style={{ color: 'var(--nv-text-muted)', fontSize: 11 }}>· {note}</span>}
    </div>
    {children}
  </div>
);

const Grid: React.FC<{ items: DbTypeInfo[]; value?: string; onChange: (k: string) => void }> = ({ items, value, onChange }) => (
  <div style={{
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
    gap: 8
  }}>
    {items.map((it) => {
      const selected = value === it.key;
      const disabled = it.support === 'unsupported';

      const card = (
        <div
          key={it.key}
          onClick={() => { if (!disabled) onChange(it.key); }}
          onDoubleClick={() => { if (!disabled) onChange(it.key); }}
          style={{
            position: 'relative',
            padding: '10px 10px',
            borderRadius: 6,
            border: `1px solid ${selected ? 'var(--nv-brand)' : 'var(--nv-border-subtle)'}`,
            background: disabled
              ? 'var(--nv-bg-strip)'
              : selected
                ? 'var(--nv-brand-soft)'
                : 'var(--nv-bg-surface)',
            cursor: disabled ? 'not-allowed' : 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            transition: 'all 0.15s',
            boxShadow: selected ? '0 0 0 1px var(--nv-brand)' : 'none',
            opacity: disabled ? 0.55 : 1
          }}
        >
          <div style={{
            width: 32,
            height: 32,
            borderRadius: 6,
            background: it.color,
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 13,
            fontWeight: 600,
            flexShrink: 0,
            letterSpacing: 0.2,
            filter: disabled ? 'grayscale(0.6)' : 'none'
          }}>
            {it.monogram}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{
              fontSize: 12,
              fontWeight: 500,
              color: 'var(--nv-text-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              display: 'flex',
              alignItems: 'center',
              gap: 4
            }}>
              {it.name}
              {it.vendor && (
                <span style={{
                  fontSize: 9,
                  fontWeight: 600,
                  color: '#fff',
                  background: VENDOR_BRAND[it.vendor],
                  padding: '0 4px',
                  borderRadius: 6,
                  lineHeight: '14px',
                  letterSpacing: 0.2,
                  flexShrink: 0
                }}>
                  {VENDOR_LABEL[it.vendor]}
                </span>
              )}
            </div>
            <div style={{
              fontSize: 10,
              color: 'var(--nv-text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}>
              {disabled
                ? '暂不支持'
                : it.runtimeType
                  ? (it.runtimeType + (it.defaultPort > 0 ? ` · :${it.defaultPort}` : ''))
                  : ''}
            </div>
          </div>
          {selected && !disabled && (
            <CheckCircleFilled style={{
              position: 'absolute',
              top: 4,
              right: 4,
              color: 'var(--nv-brand)',
              fontSize: 14
            }} />
          )}
          {disabled && (
            <StopOutlined style={{
              position: 'absolute',
              top: 4,
              right: 4,
              color: 'var(--nv-text-muted)',
              fontSize: 12
            }} />
          )}
        </div>
      );

      // 给基本支持的提示和不支持的解释加 Tooltip
      if (disabled) {
        return (
          <Tooltip key={it.key} title={`${it.name} 当前没有集成对应驱动，无法新建连接`} placement="top">
            <span>{card}</span>
          </Tooltip>
        );
      }
      if (it.hint) {
        return (
          <Tooltip key={it.key} title={it.hint} placement="top">
            <span>{card}</span>
          </Tooltip>
        );
      }
      return <span key={it.key}>{card}</span>;
    })}
  </div>
);

export default DbTypePicker;
