/**
 * 轻量级 SQL 美化器。
 *
 * 设计目标：
 *  - 不依赖外部库；
 *  - 保留字符串字面量、反引号标识、双引号标识、行注释 (`-- ...`) 和块注释 (`/* ... *\/`) 中的内容不被改动；
 *  - 关键字大写（仅作用在非字符串非注释片段上）；
 *  - 在主要子句关键字前断行；
 *  - 在 AND / OR 前断行并缩进 2 个空格；
 *  - 多语句以空行分隔。
 *
 * 不是解析器，遇到极端 SQL（嵌套子查询的复杂格式）也只能给出"可读"的结果，
 * 但不会破坏字符串/注释里的内容，对于大多数手写 SQL 已经够用。
 */

const KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'BY', 'HAVING', 'LIMIT', 'OFFSET',
  'UNION', 'INTERSECT', 'EXCEPT', 'ALL', 'DISTINCT',
  'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'NATURAL', 'ON', 'USING',
  'AND', 'OR', 'NOT', 'AS', 'IS', 'NULL', 'IN', 'BETWEEN', 'LIKE', 'REGEXP',
  'EXISTS', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE',
  'CREATE', 'DROP', 'ALTER', 'ADD', 'COLUMN', 'CHANGE', 'MODIFY', 'RENAME', 'TO',
  'TABLE', 'VIEW', 'FUNCTION', 'PROCEDURE', 'TRIGGER', 'INDEX', 'UNIQUE',
  'PRIMARY', 'KEY', 'FOREIGN', 'CHECK', 'CONSTRAINT', 'REFERENCES', 'CASCADE',
  'DEFAULT', 'AUTO_INCREMENT', 'COMMENT', 'CHARACTER', 'COLLATE', 'ENGINE',
  'BEGIN', 'DECLARE', 'IF', 'ELSEIF', 'WHILE', 'LOOP', 'DO', 'CALL', 'RETURN', 'RETURNS',
  'BEFORE', 'AFTER', 'FOR', 'EACH', 'ROW',
  'TRUE', 'FALSE', 'ASC', 'DESC',
  'WITH', 'RECURSIVE',
  'CAST', 'CONVERT', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'IFNULL', 'COALESCE',
  'INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'DECIMAL', 'NUMERIC',
  'FLOAT', 'DOUBLE', 'REAL', 'BOOLEAN', 'BIT',
  'VARCHAR', 'CHAR', 'TEXT', 'LONGTEXT', 'MEDIUMTEXT', 'TINYTEXT',
  'BLOB', 'LONGBLOB', 'MEDIUMBLOB', 'TINYBLOB', 'BINARY', 'VARBINARY',
  'DATE', 'DATETIME', 'TIMESTAMP', 'TIME', 'YEAR',
  'ENUM', 'JSON', 'UNSIGNED', 'ZEROFILL'
];

/** 主要子句：前面强制换行 */
const MAJOR_CLAUSES_SINGLE = [
  'SELECT', 'FROM', 'WHERE', 'HAVING', 'VALUES', 'SET',
  'LIMIT', 'OFFSET', 'ON'
];

/** 主要子句：多个单词，必须按整体匹配 */
const MAJOR_CLAUSES_MULTI = [
  'GROUP BY', 'ORDER BY',
  'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'OUTER JOIN', 'CROSS JOIN',
  'LEFT OUTER JOIN', 'RIGHT OUTER JOIN', 'FULL OUTER JOIN', 'NATURAL JOIN',
  'JOIN',
  'UNION ALL', 'UNION',
  'INSERT INTO', 'DELETE FROM', 'UPDATE'
];

/** 次级关键字：换行 + 2 空格缩进 */
const SUB_CLAUSES = ['AND', 'OR'];

const KW_SET = new Set(KEYWORDS.map((k) => k.toUpperCase()));

interface Slice {
  /** 'code' = 普通片段（参与格式化）；'lit' = 字符串/标识符/注释，原样保留 */
  type: 'code' | 'lit';
  text: string;
}

/**
 * 第一步：把字符串、反引号、双引号、`/* *\/` 块注释、`-- ` 行注释抠出来变成"原样保留片段"。
 * 之后的格式化只在 'code' 片段上进行，避免破坏字面量内容。
 */
function tokenize(sql: string): Slice[] {
  const out: Slice[] = [];
  let buf = '';
  let i = 0;
  const n = sql.length;
  const flush = () => { if (buf) { out.push({ type: 'code', text: buf }); buf = ''; } };

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    // 行注释 -- ...
    if (ch === '-' && next === '-') {
      flush();
      let j = i;
      while (j < n && sql[j] !== '\n') j++;
      out.push({ type: 'lit', text: sql.slice(i, j) });
      i = j;
      continue;
    }

    // 块注释 /* ... */
    if (ch === '/' && next === '*') {
      flush();
      let j = i + 2;
      while (j < n - 1 && !(sql[j] === '*' && sql[j + 1] === '/')) j++;
      j = Math.min(n, j + 2);
      out.push({ type: 'lit', text: sql.slice(i, j) });
      i = j;
      continue;
    }

    // 字符串 / 引号标识符
    if (ch === "'" || ch === '"' || ch === '`') {
      flush();
      const q = ch;
      let j = i + 1;
      while (j < n) {
        const cj = sql[j];
        if (cj === '\\') { j += 2; continue; }
        // SQL 风格的转义：连续两个引号 = 一个引号
        if (cj === q && sql[j + 1] === q) { j += 2; continue; }
        if (cj === q) { j++; break; }
        j++;
      }
      out.push({ type: 'lit', text: sql.slice(i, j) });
      i = j;
      continue;
    }

    buf += ch;
    i++;
  }

  flush();
  return out;
}

/** 把单个 'code' 片段格式化（关键字大写、压缩空白），用占位符保护字面量。 */
function formatCode(code: string): string {
  let work = code;

  // 压缩空白（保留单个空格）
  work = work.replace(/\s+/g, ' ');

  // 关键字大写
  work = work.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (m) => {
    if (KW_SET.has(m.toUpperCase())) return m.toUpperCase();
    return m;
  });

  // 多词主要子句：先做（避免 GROUP / ORDER 单独换行）
  for (const k of MAJOR_CLAUSES_MULTI) {
    const re = new RegExp(`\\s*\\b${k.replace(/ /g, '\\s+')}\\b`, 'g');
    work = work.replace(re, '\n' + k);
  }

  // 单词主要子句
  // 先排除已经是多词子句开头的（如 ON 在 LEFT JOIN ... ON）
  for (const k of MAJOR_CLAUSES_SINGLE) {
    const re = new RegExp(`\\s*\\b${k}\\b`, 'g');
    work = work.replace(re, '\n' + k);
  }

  // AND / OR 缩进
  for (const k of SUB_CLAUSES) {
    const re = new RegExp(`\\s*\\b${k}\\b`, 'g');
    work = work.replace(re, '\n  ' + k);
  }

  // 逗号后保持单空格（不强制换行，避免列表变得过散）
  work = work.replace(/\s*,\s*/g, ', ');

  // 分号后空行
  work = work.replace(/\s*;\s*/g, ';\n\n');

  // 圆括号紧贴标识符（去掉 fn (...) 之间多出的空格）
  work = work.replace(/([A-Za-z0-9_])\s+\(/g, (full, ch) => {
    // 关键字保留空格，函数调用紧贴
    const tokenMatch = work.slice(0, work.indexOf(full) + 1).match(/([A-Za-z0-9_]+)$/);
    const word = tokenMatch ? tokenMatch[1] : ch;
    if (KW_SET.has(word.toUpperCase())) return ch + ' (';
    return ch + '(';
  });

  // 括号内紧贴
  work = work.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');

  return work;
}

export function beautifySQL(sql: string): string {
  if (!sql.trim()) return sql;
  const slices = tokenize(sql);

  // 用唯一占位符替换 lit
  const placeholders: string[] = [];
  let assembled = '';
  for (const s of slices) {
    if (s.type === 'lit') {
      const ph = `\u0001${placeholders.length}\u0001`;
      placeholders.push(s.text);
      assembled += ph;
    } else {
      assembled += s.text;
    }
  }

  let formatted = formatCode(assembled);

  // 还原 lit
  formatted = formatted.replace(/\u0001(\d+)\u0001/g, (_, idx) => placeholders[Number(idx)]);

  // 收尾：去掉文件首尾空白行、规范化换行
  formatted = formatted.replace(/^\s*\n+/, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  return formatted;
}
