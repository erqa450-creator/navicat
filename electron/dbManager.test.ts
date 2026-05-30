import { describe, it, expect } from 'vitest';
import { SUPPORTED_TYPES, isSupportedType } from './dbManager';
import { ALLOWED_RUNTIME_TYPES } from '../src/data/dbTypes';

describe('dbManager type contract', () => {
  it('SUPPORTED_TYPES has the same set as src/data/dbTypes ALLOWED_RUNTIME_TYPES', () => {
    expect(new Set(SUPPORTED_TYPES)).toEqual(new Set(ALLOWED_RUNTIME_TYPES));
  });

  it('isSupportedType accepts every runtime type', () => {
    for (const t of SUPPORTED_TYPES) {
      expect(isSupportedType(t)).toBe(true);
    }
  });

  it('isSupportedType rejects historical bug values', () => {
    // 这些字符串以前会被 NewConnectionDialog 当作 type 提交
    expect(isSupportedType('Microsoft SQL Server')).toBe(false);
    expect(isSupportedType('postgres')).toBe(false);
    expect(isSupportedType('mssql')).toBe(false);
    expect(isSupportedType('')).toBe(false);
    expect(isSupportedType(null)).toBe(false);
    expect(isSupportedType(undefined)).toBe(false);
  });
});
