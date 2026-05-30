/**
 * Elasticsearch 驱动 - 纯函数单元测试。
 *
 * 真实集群相关的 API（search / bulk / indices / cluster）在此不做集成测试，
 * 而是验证驱动里那些"纯解析 / 类型推断"辅助函数的契约：
 *   - parseRestCommand:  解析 REST 风格命令
 *   - looksLikeJsonDsl / looksLikeSql: 命令分流
 *   - splitEsScript:     批量脚本拆分
 *   - flattenMapping:    mapping → 列定义
 */

import { describe, it, expect } from 'vitest';
import {
  parseRestCommand,
  looksLikeJsonDsl,
  looksLikeSql,
  splitEsScript,
  flattenMapping
} from './elasticsearch';

describe('elasticsearch driver helpers', () => {
  describe('parseRestCommand', () => {
    it('parses a single line GET without body', () => {
      const r = parseRestCommand('GET /_cat/indices?format=json');
      expect(r).not.toBeNull();
      expect(r!.method).toBe('GET');
      expect(r!.path).toBe('/_cat/indices?format=json');
      expect(r!.body).toBeUndefined();
    });

    it('parses POST with JSON body across multiple lines', () => {
      const r = parseRestCommand('POST /idx/_search\n{"query":{"match_all":{}}}');
      expect(r).not.toBeNull();
      expect(r!.method).toBe('POST');
      expect(r!.path).toBe('/idx/_search');
      expect(r!.body).toEqual({ query: { match_all: {} } });
    });

    it('throws on invalid body JSON', () => {
      expect(() => parseRestCommand('POST /idx/_search\n{not json}')).toThrowError();
    });

    it('returns null when first line is not a verb path', () => {
      expect(parseRestCommand('SELECT * FROM idx')).toBeNull();
      expect(parseRestCommand('{ "ping": 1 }')).toBeNull();
      expect(parseRestCommand('')).toBeNull();
    });

    it('uppercases verb', () => {
      const r = parseRestCommand('get /_cluster/health');
      expect(r).not.toBeNull();
      expect(r!.method).toBe('GET');
    });
  });

  describe('command sniffing', () => {
    it('looksLikeJsonDsl matches { … } and [ … ]', () => {
      expect(looksLikeJsonDsl('{"query":{"match_all":{}}}')).toBe(true);
      expect(looksLikeJsonDsl('  [1,2,3]  ')).toBe(true);
      expect(looksLikeJsonDsl('SELECT * FROM idx')).toBe(false);
      expect(looksLikeJsonDsl('GET /idx/_search')).toBe(false);
    });

    it('looksLikeSql matches SELECT/SHOW/DESC variants', () => {
      expect(looksLikeSql('SELECT * FROM idx')).toBe(true);
      expect(looksLikeSql('select count(*) from idx')).toBe(true);
      expect(looksLikeSql('SHOW TABLES')).toBe(true);
      expect(looksLikeSql('DESC idx')).toBe(true);
      expect(looksLikeSql('GET /idx/_search')).toBe(false);
      expect(looksLikeSql('{ "query": ... }')).toBe(false);
    });
  });

  describe('splitEsScript', () => {
    it('splits on blank lines', () => {
      const text = 'GET /_cat/indices\n\nGET /_cluster/health';
      expect(splitEsScript(text)).toEqual(['GET /_cat/indices', 'GET /_cluster/health']);
    });

    it('splits on a new VERB /path even without blank line', () => {
      const text = 'GET /a\nGET /b';
      expect(splitEsScript(text)).toEqual(['GET /a', 'GET /b']);
    });

    it('keeps body lines together with their VERB line', () => {
      const text = 'POST /idx/_search\n{"size":1}\n\nGET /_cluster/health';
      expect(splitEsScript(text)).toEqual([
        'POST /idx/_search\n{"size":1}',
        'GET /_cluster/health'
      ]);
    });

    it('returns [] for empty input', () => {
      expect(splitEsScript('')).toEqual([]);
      expect(splitEsScript('\n\n  \n')).toEqual([]);
    });
  });

  describe('flattenMapping', () => {
    it('flattens a flat mapping', () => {
      const props = {
        title: { type: 'text' },
        views: { type: 'integer' }
      };
      expect(flattenMapping(props)).toEqual([
        { name: 'title', type: 'text', nullable: true },
        { name: 'views', type: 'integer', nullable: true }
      ]);
    });

    it('flattens nested object properties using dotted names', () => {
      const props = {
        user: {
          properties: {
            name: { type: 'keyword' },
            age: { type: 'integer' }
          }
        }
      };
      expect(flattenMapping(props)).toEqual([
        { name: 'user.name', type: 'keyword', nullable: true },
        { name: 'user.age', type: 'integer', nullable: true }
      ]);
    });

    it('expands multi-fields and keeps the parent', () => {
      const props = {
        title: {
          type: 'text',
          fields: {
            raw: { type: 'keyword' }
          }
        }
      };
      const out = flattenMapping(props);
      // 包含父字段 + 子字段
      expect(out).toEqual(expect.arrayContaining([
        { name: 'title', type: 'text', nullable: true },
        { name: 'title.raw', type: 'keyword', nullable: true }
      ]));
    });

    it('returns [] for null/empty', () => {
      expect(flattenMapping({} as any)).toEqual([]);
      // @ts-expect-error 故意传 null 测试容错
      expect(flattenMapping(null)).toEqual([]);
    });
  });
});
