import { describe, it, expect } from 'vitest';
import { groupConnections } from './groups';

describe('groupConnections', () => {
  const conns = [
    { name: 'a' },
    { name: 'b' },
    { name: 'c' },
    { name: 'd' }
  ];

  it('returns all connections ungrouped when no groups exist', () => {
    const out = groupConnections(conns, { groups: [], assign: {} });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('未分组');
    expect(out[0].isUngrouped).toBe(true);
    expect(out[0].connections.map((c) => c.name)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('preserves group order and adds an ungrouped tail when needed', () => {
    const out = groupConnections(conns, {
      groups: ['prod', 'dev'],
      assign: { a: 'prod', b: 'dev' }
    });
    expect(out.map((b) => b.name)).toEqual(['prod', 'dev', '未分组']);
    expect(out[0].connections.map((c) => c.name)).toEqual(['a']);
    expect(out[1].connections.map((c) => c.name)).toEqual(['b']);
    expect(out[2].connections.map((c) => c.name)).toEqual(['c', 'd']);
  });

  it('hides the ungrouped bucket when every connection is grouped', () => {
    const out = groupConnections(conns, {
      groups: ['x'],
      assign: { a: 'x', b: 'x', c: 'x', d: 'x' }
    });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('x');
  });

  it('treats unknown group names as ungrouped', () => {
    const out = groupConnections(conns, {
      groups: ['prod'],
      assign: { a: 'prod', b: 'this-group-does-not-exist' }
    });
    // b 落入未分组桶
    const ungrouped = out.find((b) => b.isUngrouped)!;
    expect(ungrouped.connections.map((c) => c.name)).toEqual(['b', 'c', 'd']);
  });
});
