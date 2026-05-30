/**
 * SQL 方言适配层 - 让视图/函数/过程设计器能跨数据库工作。
 *
 * 各类适配器返回：
 *   - 元数据查询 SQL（取出已有视图/函数定义）
 *   - 生成 CREATE / DROP DDL 的工具
 *   - 标识符引号风格
 *   - 是否支持视图 / 函数 / 过程 / OUT 参数 / RETURNS / DETERMINISTIC 等
 *
 * 调用方根据 ConnectionInfo.type 拿到对应 dialect 实例后，再决定 UI 显示哪些字段。
 */

export type DbType =
  | 'MySQL' | 'MariaDB' | 'PostgreSQL' | 'SQLite' | 'SQL Server'
  | 'Oracle' | 'MongoDB' | 'Redis' | 'ClickHouse' | 'Cassandra'
  | 'Elasticsearch' | 'Snowflake';

// =============================================================================
// 视图相关
// =============================================================================

export interface ViewDialect {
  /** 是否支持视图（false 时 UI 应当显示"该数据库不支持视图"） */
  supportsViews: boolean;

  /** 是否支持 ALGORITHM / SQL SECURITY / WITH CHECK OPTION 这类 MySQL 特性 */
  supportsAlgorithm: boolean;
  supportsSqlSecurity: boolean;
  supportsCheckOption: boolean;

  /** 标识符引号 */
  quote(name: string): string;

  /**
   * 用 dbName + viewName 构造一个 "fetch view definition" SQL。
   * 渲染端 executeSQL 后，从结果里取 row 字段名为 'definition' 的列。
   * 如果数据库需要切库，调用方负责传 db 参数到 executeSQL。
   */
  fetchViewDefinitionSQL(db: string, viewName: string): {
    sql: string;
    /** 结果集中放定义的列名（本辅助类已 alias 成 'definition'） */
    column: string;
    /** 额外可读字段名 → 中文标签，可选 */
    extraColumns?: { key: string; label: string }[];
  };

  /** 生成 CREATE / CREATE OR REPLACE 语句 */
  buildCreateViewSQL(opts: {
    dbName: string;
    viewName: string;
    isNew: boolean;
    definition: string;
    /** MySQL only */
    algorithm?: string;
    sqlSecurity?: string;
    checkOption?: string;
  }): string;

  /** DROP VIEW */
  buildDropViewSQL(dbName: string, viewName: string): string;
}

// ---- 实现 ----

function backtick(name: string): string {
  return '`' + name.replace(/`/g, '``') + '`';
}
function dquote(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}
function bracket(name: string): string {
  return '[' + name.replace(/\]/g, ']]') + ']';
}

const MYSQL_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: true,
  supportsSqlSecurity: true,
  supportsCheckOption: true,
  quote: backtick,
  fetchViewDefinitionSQL(db, viewName) {
    // 注意：information_schema.VIEWS 在 MySQL/MariaDB 都存在
    return {
      sql: `SELECT VIEW_DEFINITION AS definition,
                   IS_UPDATABLE AS is_updatable,
                   CHECK_OPTION AS check_option,
                   SECURITY_TYPE AS security_type
            FROM information_schema.VIEWS
            WHERE TABLE_SCHEMA = '${db.replace(/'/g, "''")}'
              AND TABLE_NAME = '${viewName.replace(/'/g, "''")}'
            LIMIT 1`,
      column: 'definition',
      extraColumns: [
        { key: 'check_option', label: 'CHECK 选项' },
        { key: 'security_type', label: 'SQL 安全性' },
        { key: 'is_updatable', label: '是否可更新' }
      ]
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition, algorithm, sqlSecurity, checkOption }) {
    const head = isNew ? `CREATE` : `CREATE OR REPLACE`;
    const algo = algorithm ? `ALGORITHM=${algorithm} ` : '';
    const sec = sqlSecurity ? `SQL SECURITY ${sqlSecurity} ` : '';
    const tail = checkOption && checkOption !== 'NONE' ? `\nWITH ${checkOption} CHECK OPTION` : '';
    return `${head} ${algo}${sec}VIEW ${backtick(viewName)} AS\n${definition}${tail};`;
  },
  buildDropViewSQL(_db, viewName) {
    return `DROP VIEW IF EXISTS ${backtick(viewName)};`;
  }
};

const POSTGRES_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: true, // PG 支持 WITH CHECK OPTION（SQL 标准）
  quote: dquote,
  fetchViewDefinitionSQL(db, viewName) {
    // pg_views 视图在所有 schema 可见；这里 db 可以当 schema 名（或留 'public'）
    // 但用户的 db 通常是数据库名而不是 schema。我们尝试同时按 schemaname=db 或 schemaname='public' 找
    const safe = viewName.replace(/'/g, "''");
    const dbSafe = db.replace(/'/g, "''");
    return {
      sql: `SELECT definition
            FROM pg_views
            WHERE viewname = '${safe}'
              AND (schemaname = '${dbSafe}' OR schemaname = 'public')
            ORDER BY CASE WHEN schemaname = '${dbSafe}' THEN 0 ELSE 1 END
            LIMIT 1`,
      column: 'definition'
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition, checkOption }) {
    const head = isNew ? `CREATE VIEW` : `CREATE OR REPLACE VIEW`;
    const tail = checkOption && checkOption !== 'NONE' ? `\nWITH ${checkOption} CHECK OPTION` : '';
    return `${head} ${dquote(viewName)} AS\n${definition}${tail};`;
  },
  buildDropViewSQL(_db, viewName) {
    return `DROP VIEW IF EXISTS ${dquote(viewName)};`;
  }
};

const MSSQL_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: true, // T-SQL: WITH CHECK OPTION 也存在
  quote: bracket,
  fetchViewDefinitionSQL(_db, viewName) {
    const safe = viewName.replace(/'/g, "''");
    return {
      sql: `SELECT OBJECT_DEFINITION(OBJECT_ID(N'${safe}')) AS definition`,
      column: 'definition'
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition, checkOption }) {
    // T-SQL 没有 CREATE OR REPLACE；新建 / 修改使用 CREATE 或 ALTER
    const head = isNew ? `CREATE VIEW` : `ALTER VIEW`;
    const tail = checkOption && checkOption !== 'NONE' ? `\nWITH CHECK OPTION` : '';
    return `${head} ${bracket(viewName)} AS\n${definition}${tail};`;
  },
  buildDropViewSQL(_db, viewName) {
    return `IF OBJECT_ID(N'${bracket(viewName).replace(/^\[|\]$/g, '')}', N'V') IS NOT NULL DROP VIEW ${bracket(viewName)};`;
  }
};

const ORACLE_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: true, // Oracle: WITH READ ONLY / WITH CHECK OPTION
  quote: dquote,
  fetchViewDefinitionSQL(db, viewName) {
    const safe = viewName.toUpperCase().replace(/'/g, "''");
    const owner = db.toUpperCase().replace(/'/g, "''");
    return {
      sql: `SELECT TEXT AS definition FROM ALL_VIEWS
            WHERE OWNER = '${owner}' AND VIEW_NAME = '${safe}'`,
      column: 'definition'
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition, checkOption }) {
    const head = isNew ? `CREATE VIEW` : `CREATE OR REPLACE VIEW`;
    const tail = checkOption && checkOption !== 'NONE' ? `\nWITH ${checkOption === 'CASCADED' ? 'CHECK OPTION' : checkOption}` : '';
    return `${head} ${dquote(viewName)} AS\n${definition}${tail}`;
  },
  buildDropViewSQL(_db, viewName) {
    return `DROP VIEW ${dquote(viewName)}`;
  }
};

const SQLITE_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: false,
  quote: dquote,
  fetchViewDefinitionSQL(_db, viewName) {
    const safe = viewName.replace(/'/g, "''");
    return {
      sql: `SELECT sql AS definition FROM sqlite_master
            WHERE type='view' AND name='${safe}'`,
      column: 'definition'
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition }) {
    // SQLite 无 OR REPLACE，需要先 DROP
    const head = isNew ? `CREATE VIEW` : `CREATE VIEW`;
    return `${head} ${dquote(viewName)} AS\n${definition};`;
  },
  buildDropViewSQL(_db, viewName) {
    return `DROP VIEW IF EXISTS ${dquote(viewName)};`;
  }
};

const CLICKHOUSE_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: false,
  quote: backtick,
  fetchViewDefinitionSQL(db, viewName) {
    const safeDb = db.replace(/'/g, "''");
    const safe = viewName.replace(/'/g, "''");
    return {
      sql: `SELECT create_table_query AS definition FROM system.tables
            WHERE database = '${safeDb}' AND name = '${safe}'`,
      column: 'definition'
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition }) {
    const head = isNew ? `CREATE VIEW` : `CREATE OR REPLACE VIEW`;
    return `${head} ${backtick(viewName)} AS\n${definition};`;
  },
  buildDropViewSQL(_db, viewName) {
    return `DROP VIEW IF EXISTS ${backtick(viewName)};`;
  }
};

const SNOWFLAKE_VIEW: ViewDialect = {
  supportsViews: true,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: false,
  quote: dquote,
  fetchViewDefinitionSQL(db, viewName) {
    // db 形如 "MYDB" 或 "MYDB.PUBLIC"
    const parts = db.split('.');
    const dbName = parts[0]?.toUpperCase().replace(/'/g, "''");
    const schema = (parts[1] ?? 'PUBLIC').toUpperCase().replace(/'/g, "''");
    const safe = viewName.toUpperCase().replace(/'/g, "''");
    return {
      sql: `SELECT VIEW_DEFINITION AS definition,
                   IS_UPDATABLE AS is_updatable,
                   COMMENT AS comment
            FROM ${dquote(dbName)}.INFORMATION_SCHEMA.VIEWS
            WHERE TABLE_SCHEMA = '${schema}' AND TABLE_NAME = '${safe}'
            LIMIT 1`,
      column: 'definition',
      extraColumns: [
        { key: 'is_updatable', label: '是否可更新' },
        { key: 'comment', label: '注释' }
      ]
    };
  },
  buildCreateViewSQL({ viewName, isNew, definition }) {
    const head = isNew ? `CREATE VIEW` : `CREATE OR REPLACE VIEW`;
    return `${head} ${dquote(viewName)} AS\n${definition};`;
  },
  buildDropViewSQL(_db, viewName) {
    return `DROP VIEW IF EXISTS ${dquote(viewName)};`;
  }
};

/** NoSQL 不支持视图 */
const NO_VIEW: ViewDialect = {
  supportsViews: false,
  supportsAlgorithm: false,
  supportsSqlSecurity: false,
  supportsCheckOption: false,
  quote: (s) => s,
  fetchViewDefinitionSQL: () => ({ sql: '', column: 'definition' }),
  buildCreateViewSQL: () => '',
  buildDropViewSQL: () => ''
};

export function getViewDialect(type: DbType | undefined): ViewDialect {
  switch (type) {
    case 'MySQL':
    case 'MariaDB': return MYSQL_VIEW;
    case 'PostgreSQL': return POSTGRES_VIEW;
    case 'SQL Server': return MSSQL_VIEW;
    case 'Oracle': return ORACLE_VIEW;
    case 'SQLite': return SQLITE_VIEW;
    case 'ClickHouse': return CLICKHOUSE_VIEW;
    case 'Snowflake': return SNOWFLAKE_VIEW;
    case 'MongoDB':
    case 'Redis':
    case 'Cassandra':
    default: return NO_VIEW;
  }
}

// =============================================================================
// 函数 / 过程相关
// =============================================================================

export type Routine = 'function' | 'procedure';

export interface RoutineDialect {
  supportsFunctions: boolean;
  supportsProcedures: boolean;
  /** 函数声明里有 RETURNS（MySQL/PG/Oracle）；ClickHouse 没有真正函数 */
  hasReturns: boolean;
  /** 是否支持 IN/OUT/INOUT 参数（PG 用 OUT，MySQL 也支持） */
  supportsOutParams: boolean;
  /** DETERMINISTIC / IMMUTABLE / STABLE / VOLATILE 声明 */
  supportsDeterministic: boolean;
  /** SQL SECURITY DEFINER/INVOKER */
  supportsSqlSecurity: boolean;

  quote(name: string): string;

  /** 列出 schema 下的函数 + 过程；用于检查名称是否已存在等。可选 */
  listRoutinesSQL?(db: string): string;

  /** 取已有例程的元信息；返回字段名 'routine_type' / 'data_type' / 'is_deterministic' /
   *  'sql_data_access' / 'security_type' / 'definer' / 'comment' / 'definition' 等。 */
  fetchRoutineMetaSQL(db: string, name: string): { sql: string };

  /** 取参数列表，返回 'ordinal' / 'mode' / 'name' / 'type' 列 */
  fetchRoutineParamsSQL(db: string, name: string): { sql: string };

  /** 取例程主体（PL/SQL / T-SQL）；MySQL 用 SHOW CREATE，PG 用 pg_get_functiondef，等等 */
  fetchRoutineBodySQL(db: string, name: string, routine: Routine): { sql: string; column: string };

  /** 根据 body 反推 BEGIN..END 主体（不同方言可能给出 LANGUAGE plpgsql 包装） */
  extractBody?(ddl: string): string;

  /** 构造 CREATE 语句 */
  buildCreateRoutineSQL(opts: {
    routine: Routine;
    name: string;
    params: { mode: 'IN' | 'OUT' | 'INOUT'; name: string; type: string }[];
    returnType?: string;
    body: string;
    deterministic?: boolean;
    sqlSecurity?: string;
    dataAccess?: string;
    definer?: string;
    comment?: string;
  }): string;

  /** 构造 DROP 语句 */
  buildDropRoutineSQL(routine: Routine, name: string, paramTypes?: string[]): string;

  /** 由参数类型把 UI 输入字符串转 SQL 字面量 */
  literalFor(type: string, raw: string): string;

  /** 调用函数：返回 "SELECT fn(args) AS result"（MySQL/PG）或 Oracle "SELECT fn(args) FROM DUAL" */
  buildFunctionCallSQL(name: string, args: string[]): string;

  /** 调用过程：返回 ["SET @v=...; CALL ...; SELECT @v"] 这种语句序列 */
  buildProcedureCallSQL(name: string, params: { mode: 'IN' | 'OUT' | 'INOUT'; name: string; type: string }[], values: Record<string, string>): { setUp: string; call: string; readBack: string };

  /** 默认函数体（为新建时给个起点） */
  defaultBody(routine: Routine): string;
}

// 共用工具
function escapeStr(v: string): string {
  return "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

const NUMERIC_RE = /^(INT|BIGINT|SMALLINT|TINYINT|MEDIUMINT|DECIMAL|FLOAT|DOUBLE|NUMERIC|REAL|BIT|BOOLEAN|NUMBER)/;

function defaultLiteralFor(type: string, raw: string): string {
  const t = type.toUpperCase();
  const v = raw.trim();
  if (v === '' || v.toUpperCase() === 'NULL') return 'NULL';
  if (NUMERIC_RE.test(t)) return v;
  return escapeStr(v);
}

function buildParamListMysql(params: { mode: 'IN' | 'OUT' | 'INOUT'; name: string; type: string }[], routine: Routine): string {
  return params
    .filter((p) => p.name.trim())
    .map((p) => {
      const n = backtick(p.name.trim());
      if (routine === 'function') return `${n} ${p.type}`;
      return `${p.mode} ${n} ${p.type}`;
    })
    .join(', ');
}

const MYSQL_ROUTINE: RoutineDialect = {
  supportsFunctions: true,
  supportsProcedures: true,
  hasReturns: true,
  supportsOutParams: true,
  supportsDeterministic: true,
  supportsSqlSecurity: true,
  quote: backtick,
  fetchRoutineMetaSQL(db, name) {
    return {
      sql: `SELECT ROUTINE_TYPE AS routine_type, DATA_TYPE AS data_type,
                   DTD_IDENTIFIER AS dtd_identifier,
                   IS_DETERMINISTIC AS is_deterministic,
                   SQL_DATA_ACCESS AS sql_data_access,
                   SECURITY_TYPE AS security_type,
                   DEFINER AS definer,
                   ROUTINE_COMMENT AS comment
            FROM information_schema.ROUTINES
            WHERE ROUTINE_SCHEMA = ${escapeStr(db)} AND ROUTINE_NAME = ${escapeStr(name)}
            LIMIT 1`
    };
  },
  fetchRoutineParamsSQL(db, name) {
    return {
      sql: `SELECT ORDINAL_POSITION AS ordinal,
                   PARAMETER_MODE AS mode,
                   PARAMETER_NAME AS name,
                   DTD_IDENTIFIER AS type
            FROM information_schema.PARAMETERS
            WHERE SPECIFIC_SCHEMA = ${escapeStr(db)} AND SPECIFIC_NAME = ${escapeStr(name)}
            ORDER BY ORDINAL_POSITION`
    };
  },
  fetchRoutineBodySQL(_db, name, routine) {
    const verb = routine === 'function' ? 'FUNCTION' : 'PROCEDURE';
    return {
      sql: `SHOW CREATE ${verb} ${backtick(name)}`,
      column: routine === 'function' ? 'Create Function' : 'Create Procedure'
    };
  },
  extractBody(ddl) {
    const m = ddl.match(/BEGIN[\s\S]*END\b/i);
    if (m) return m[0];
    const m2 = ddl.match(/RETURNS\s+\S+(?:\s+(?:DETERMINISTIC|NOT\s+DETERMINISTIC|CONTAINS\s+SQL|NO\s+SQL|READS\s+SQL\s+DATA|MODIFIES\s+SQL\s+DATA|SQL\s+SECURITY\s+\w+|COMMENT\s+'[^']*'))*\s+([\s\S]+)$/i);
    if (m2) return m2[1].trim();
    return ddl;
  },
  buildCreateRoutineSQL({ routine, name, params, returnType, body, deterministic, sqlSecurity, dataAccess, definer, comment }) {
    const charac: string[] = [];
    if (deterministic !== undefined) charac.push(deterministic ? 'DETERMINISTIC' : 'NOT DETERMINISTIC');
    if (dataAccess) charac.push(dataAccess);
    if (sqlSecurity) charac.push(`SQL SECURITY ${sqlSecurity}`);
    if (comment && comment.trim()) charac.push(`COMMENT ${escapeStr(comment.trim())}`);

    const definerClause = definer && definer.trim() ? `DEFINER = ${definer.trim()} ` : '';
    const head = routine === 'function'
      ? `CREATE ${definerClause}FUNCTION ${backtick(name)}(${buildParamListMysql(params, 'function')})\nRETURNS ${returnType ?? 'TEXT'}`
      : `CREATE ${definerClause}PROCEDURE ${backtick(name)}(${buildParamListMysql(params, 'procedure')})`;
    return [head, ...charac, body.trimEnd()].join('\n');
  },
  buildDropRoutineSQL(routine, name) {
    const verb = routine === 'function' ? 'FUNCTION' : 'PROCEDURE';
    return `DROP ${verb} IF EXISTS ${backtick(name)};`;
  },
  literalFor: defaultLiteralFor,
  buildFunctionCallSQL(name, args) {
    return `SELECT ${backtick(name)}(${args.join(', ')}) AS result`;
  },
  buildProcedureCallSQL(name, params, values) {
    const setUpLines: string[] = [];
    const callPieces: string[] = [];
    const readBackPieces: string[] = [];
    let i = 0;
    for (const p of params) {
      const pn = p.name.trim();
      if (!pn) continue;
      const uv = `@_${pn}_${i++}`;
      if (p.mode === 'IN') {
        callPieces.push(defaultLiteralFor(p.type, values[pn] ?? ''));
      } else if (p.mode === 'OUT') {
        setUpLines.push(`SET ${uv} = NULL;`);
        callPieces.push(uv);
        readBackPieces.push(`${uv} AS ${backtick(pn)}`);
      } else {
        setUpLines.push(`SET ${uv} = ${defaultLiteralFor(p.type, values[pn] ?? '')};`);
        callPieces.push(uv);
        readBackPieces.push(`${uv} AS ${backtick(pn)}`);
      }
    }
    return {
      setUp: setUpLines.join('\n'),
      call: `CALL ${backtick(name)}(${callPieces.join(', ')})`,
      readBack: readBackPieces.length > 0 ? `SELECT ${readBackPieces.join(', ')}` : ''
    };
  },
  defaultBody(routine) {
    return routine === 'function'
      ? `BEGIN\n  DECLARE result INT DEFAULT 0;\n  -- 在这里写函数体\n  RETURN result;\nEND`
      : `BEGIN\n  -- 在这里写过程体\n  SELECT 1;\nEND`;
  }
};

const POSTGRES_ROUTINE: RoutineDialect = {
  supportsFunctions: true,
  supportsProcedures: true, // PG 11+
  hasReturns: true,
  supportsOutParams: true,
  supportsDeterministic: true, // 通过 IMMUTABLE/STABLE/VOLATILE
  supportsSqlSecurity: true,   // SECURITY DEFINER/INVOKER
  quote: dquote,
  fetchRoutineMetaSQL(db, name) {
    const safe = name.replace(/'/g, "''");
    const safeDb = db.replace(/'/g, "''");
    return {
      sql: `SELECT
              CASE p.prokind WHEN 'f' THEN 'FUNCTION' WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END AS routine_type,
              pg_catalog.format_type(p.prorettype, NULL) AS data_type,
              pg_catalog.format_type(p.prorettype, NULL) AS dtd_identifier,
              CASE p.provolatile WHEN 'i' THEN 'YES' ELSE 'NO' END AS is_deterministic,
              CASE p.provolatile
                WHEN 'i' THEN 'IMMUTABLE'
                WHEN 's' THEN 'STABLE'
                ELSE 'VOLATILE' END AS sql_data_access,
              CASE p.prosecdef WHEN true THEN 'DEFINER' ELSE 'INVOKER' END AS security_type,
              pg_catalog.pg_get_userbyid(p.proowner) AS definer,
              pg_catalog.obj_description(p.oid, 'pg_proc') AS comment
            FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE p.proname = '${safe}'
              AND (n.nspname = '${safeDb}' OR n.nspname = 'public')
            ORDER BY CASE WHEN n.nspname = '${safeDb}' THEN 0 ELSE 1 END
            LIMIT 1`
    };
  },
  fetchRoutineParamsSQL(db, name) {
    const safe = name.replace(/'/g, "''");
    const safeDb = db.replace(/'/g, "''");
    // PG 把参数名/模式编码到 proargnames / proargmodes
    return {
      sql: `SELECT (info).idx AS ordinal,
                   (info).mode AS mode,
                   (info).pname AS name,
                   (info).ptype AS type
            FROM (
              SELECT (
                SELECT (
                  ROW(
                    i,
                    CASE COALESCE(p.proargmodes[i], 'i') WHEN 'o' THEN 'OUT' WHEN 'b' THEN 'INOUT' WHEN 'i' THEN 'IN' ELSE 'IN' END,
                    COALESCE(p.proargnames[i], 'arg_' || i),
                    pg_catalog.format_type(t, NULL)
                  )::text
                )
              ) AS info
              FROM (
                SELECT p.*, generate_series(1, array_length(COALESCE(p.proallargtypes, p.proargtypes::oid[]), 1)) AS i,
                       UNNEST(COALESCE(p.proallargtypes, p.proargtypes::oid[])) AS t
                FROM pg_catalog.pg_proc p
                JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE p.proname = '${safe}'
                  AND (n.nspname = '${safeDb}' OR n.nspname = 'public')
                LIMIT 1
              ) p
            ) x
            ORDER BY (info).idx`
    };
  },
  fetchRoutineBodySQL(db, name, _routine) {
    const safe = name.replace(/'/g, "''");
    const safeDb = db.replace(/'/g, "''");
    return {
      sql: `SELECT pg_catalog.pg_get_functiondef(p.oid) AS ddl
            FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            WHERE p.proname = '${safe}'
              AND (n.nspname = '${safeDb}' OR n.nspname = 'public')
            ORDER BY CASE WHEN n.nspname = '${safeDb}' THEN 0 ELSE 1 END
            LIMIT 1`,
      column: 'ddl'
    };
  },
  extractBody(ddl) {
    // PG: AS $$ ... $$ LANGUAGE ...
    const m = ddl.match(/AS\s+\$([^$]*)\$([\s\S]*?)\$\1\$/);
    if (m) return m[2].trim();
    // 退化：把 LANGUAGE 之前的 AS '...' 单引号体取出
    const m2 = ddl.match(/AS\s+'([\s\S]*?)'\s*LANGUAGE/i);
    if (m2) return m2[1].trim();
    return ddl;
  },
  buildCreateRoutineSQL({ routine, name, params, returnType, body, deterministic, sqlSecurity, dataAccess, comment }) {
    const head = routine === 'function'
      ? `CREATE OR REPLACE FUNCTION ${dquote(name)}(${pgParamList(params)})\nRETURNS ${returnType || 'void'}`
      : `CREATE OR REPLACE PROCEDURE ${dquote(name)}(${pgParamList(params)})`;
    const charac: string[] = ['LANGUAGE plpgsql'];
    if (deterministic) charac.push('IMMUTABLE');
    else if (dataAccess === 'STABLE') charac.push('STABLE');
    else if (dataAccess === 'IMMUTABLE') charac.push('IMMUTABLE');
    if (sqlSecurity) charac.push(sqlSecurity === 'DEFINER' ? 'SECURITY DEFINER' : 'SECURITY INVOKER');
    const commentLine = comment && comment.trim()
      ? `\nCOMMENT ON ${routine === 'function' ? 'FUNCTION' : 'PROCEDURE'} ${dquote(name)} IS ${escapeStr(comment.trim())};`
      : '';
    // body 用 $$ 包裹
    const bodyEsc = body.includes('$$') ? body.replace(/\$\$/g, '$$_$$') : body;
    return `${head}\n${charac.join(' ')}\nAS $$\n${bodyEsc}\n$$;${commentLine}`;
  },
  buildDropRoutineSQL(routine, name, paramTypes = []) {
    const verb = routine === 'function' ? 'FUNCTION' : 'PROCEDURE';
    const sig = paramTypes.length > 0 ? `(${paramTypes.join(', ')})` : '';
    return `DROP ${verb} IF EXISTS ${dquote(name)}${sig};`;
  },
  literalFor: defaultLiteralFor,
  buildFunctionCallSQL(name, args) {
    return `SELECT ${dquote(name)}(${args.join(', ')}) AS result`;
  },
  buildProcedureCallSQL(name, params, values) {
    const inParams = params.filter((p) => p.mode === 'IN' || p.mode === 'INOUT');
    const args = inParams.map((p) => defaultLiteralFor(p.type, values[p.name.trim()] ?? ''));
    return {
      setUp: '',
      call: `CALL ${dquote(name)}(${args.join(', ')})`,
      readBack: '' // PG OUT 参数会以结果集形式返回
    };
  },
  defaultBody(routine) {
    return routine === 'function'
      ? `BEGIN\n  -- 在这里写 plpgsql 函数体\n  RETURN 0;\nEND`
      : `BEGIN\n  -- 在这里写 plpgsql 过程体\n  RAISE NOTICE 'hello';\nEND`;
  }
};

function pgParamList(params: { mode: 'IN' | 'OUT' | 'INOUT'; name: string; type: string }[]): string {
  return params
    .filter((p) => p.name.trim())
    .map((p) => `${p.mode === 'IN' ? '' : p.mode + ' '}${dquote(p.name.trim())} ${p.type}`)
    .join(', ');
}

const MSSQL_ROUTINE: RoutineDialect = {
  supportsFunctions: true,
  supportsProcedures: true,
  hasReturns: true,
  supportsOutParams: true,
  supportsDeterministic: false,
  supportsSqlSecurity: false,
  quote: bracket,
  fetchRoutineMetaSQL(_db, name) {
    const safe = name.replace(/'/g, "''");
    return {
      sql: `SELECT
              CASE WHEN o.type IN ('FN','IF','TF') THEN 'FUNCTION' ELSE 'PROCEDURE' END AS routine_type,
              ISNULL(t.name, '') AS data_type,
              ISNULL(t.name, '') AS dtd_identifier,
              'NO' AS is_deterministic,
              '' AS sql_data_access,
              '' AS security_type,
              '' AS definer,
              '' AS comment
            FROM sys.objects o
            LEFT JOIN sys.parameters pp ON pp.object_id = o.object_id AND pp.is_output = 1 AND pp.parameter_id = 0
            LEFT JOIN sys.types t ON t.user_type_id = pp.user_type_id
            WHERE o.name = N'${safe}'`
    };
  },
  fetchRoutineParamsSQL(_db, name) {
    const safe = name.replace(/'/g, "''");
    return {
      sql: `SELECT pp.parameter_id AS ordinal,
                   CASE WHEN pp.is_output = 1 AND pp.is_readonly = 1 THEN 'INOUT'
                        WHEN pp.is_output = 1 THEN 'OUT'
                        ELSE 'IN' END AS mode,
                   REPLACE(pp.name, '@', '') AS name,
                   t.name AS type
            FROM sys.parameters pp
            JOIN sys.objects o ON o.object_id = pp.object_id
            LEFT JOIN sys.types t ON t.user_type_id = pp.user_type_id
            WHERE o.name = N'${safe}' AND pp.parameter_id > 0
            ORDER BY pp.parameter_id`
    };
  },
  fetchRoutineBodySQL(_db, name) {
    const safe = name.replace(/'/g, "''");
    return {
      sql: `SELECT OBJECT_DEFINITION(OBJECT_ID(N'${safe}')) AS ddl`,
      column: 'ddl'
    };
  },
  extractBody(ddl) {
    const m = ddl.match(/AS\b([\s\S]+)$/i);
    return m ? m[1].trim() : ddl;
  },
  buildCreateRoutineSQL({ routine, name, params, returnType, body }) {
    const paramSQL = params
      .filter((p) => p.name.trim())
      .map((p) => {
        const decl = `@${p.name.trim()} ${p.type}`;
        return p.mode === 'OUT' || p.mode === 'INOUT' ? `${decl} OUTPUT` : decl;
      })
      .join(', ');
    if (routine === 'function') {
      return `CREATE FUNCTION ${bracket(name)}(${paramSQL})\nRETURNS ${returnType || 'INT'}\nAS\n${body}`;
    }
    return `CREATE PROCEDURE ${bracket(name)}\n${paramSQL ? '  ' + paramSQL : ''}\nAS\n${body}`;
  },
  buildDropRoutineSQL(routine, name) {
    const verb = routine === 'function' ? 'FUNCTION' : 'PROCEDURE';
    return `IF OBJECT_ID(N'${name.replace(/'/g, "''")}') IS NOT NULL DROP ${verb} ${bracket(name)};`;
  },
  literalFor: defaultLiteralFor,
  buildFunctionCallSQL(name, args) {
    return `SELECT ${bracket(name)}(${args.join(', ')}) AS result`;
  },
  buildProcedureCallSQL(name, params, values) {
    const setUpLines: string[] = [];
    const callPieces: string[] = [];
    const readBackPieces: string[] = [];
    for (const p of params) {
      const pn = p.name.trim();
      if (!pn) continue;
      const v = `@${pn}`;
      if (p.mode === 'IN') {
        callPieces.push(`${v} = ${defaultLiteralFor(p.type, values[pn] ?? '')}`);
      } else if (p.mode === 'OUT') {
        setUpLines.push(`DECLARE ${v} ${p.type};`);
        callPieces.push(`${v} = ${v} OUTPUT`);
        readBackPieces.push(`${v} AS ${bracket(pn)}`);
      } else {
        setUpLines.push(`DECLARE ${v} ${p.type} = ${defaultLiteralFor(p.type, values[pn] ?? '')};`);
        callPieces.push(`${v} = ${v} OUTPUT`);
        readBackPieces.push(`${v} AS ${bracket(pn)}`);
      }
    }
    return {
      setUp: setUpLines.join('\n'),
      call: `EXEC ${bracket(name)} ${callPieces.join(', ')}`,
      readBack: readBackPieces.length > 0 ? `SELECT ${readBackPieces.join(', ')}` : ''
    };
  },
  defaultBody() {
    return `BEGIN\n  -- 在这里写 T-SQL 主体\n  SELECT 1;\nEND`;
  }
};

const ORACLE_ROUTINE: RoutineDialect = {
  supportsFunctions: true,
  supportsProcedures: true,
  hasReturns: true,
  supportsOutParams: true,
  supportsDeterministic: true,
  supportsSqlSecurity: false,
  quote: dquote,
  fetchRoutineMetaSQL(db, name) {
    const owner = db.toUpperCase().replace(/'/g, "''");
    const safe = name.toUpperCase().replace(/'/g, "''");
    return {
      sql: `SELECT OBJECT_TYPE AS routine_type,
                   '' AS data_type,
                   '' AS dtd_identifier,
                   'NO' AS is_deterministic,
                   '' AS sql_data_access,
                   '' AS security_type,
                   OWNER AS definer,
                   '' AS comment
            FROM ALL_OBJECTS
            WHERE OWNER = '${owner}' AND OBJECT_NAME = '${safe}'
              AND OBJECT_TYPE IN ('FUNCTION','PROCEDURE')
            FETCH FIRST 1 ROWS ONLY`
    };
  },
  fetchRoutineParamsSQL(db, name) {
    const owner = db.toUpperCase().replace(/'/g, "''");
    const safe = name.toUpperCase().replace(/'/g, "''");
    return {
      sql: `SELECT POSITION AS ordinal,
                   IN_OUT AS mode,
                   ARGUMENT_NAME AS name,
                   DATA_TYPE AS type
            FROM ALL_ARGUMENTS
            WHERE OWNER = '${owner}' AND OBJECT_NAME = '${safe}' AND ARGUMENT_NAME IS NOT NULL
            ORDER BY POSITION`
    };
  },
  fetchRoutineBodySQL(db, name) {
    const owner = db.toUpperCase().replace(/'/g, "''");
    const safe = name.toUpperCase().replace(/'/g, "''");
    return {
      sql: `SELECT TEXT AS ddl FROM ALL_SOURCE
            WHERE OWNER = '${owner}' AND NAME = '${safe}'
              AND TYPE IN ('FUNCTION','PROCEDURE')
            ORDER BY LINE`,
      column: 'ddl' // 这里需要外部 join 多行：调用方需把所有 ddl 行拼起来
    };
  },
  extractBody(ddl) {
    // ALL_SOURCE 是逐行的，外面已经拼好了；这里取 BEGIN..END
    const m = ddl.match(/BEGIN[\s\S]*END\s*;?/i);
    return m ? m[0] : ddl;
  },
  buildCreateRoutineSQL({ routine, name, params, returnType, body, deterministic }) {
    const paramSQL = params
      .filter((p) => p.name.trim())
      .map((p) => `${dquote(p.name.trim())} ${p.mode === 'IN' ? 'IN' : p.mode === 'OUT' ? 'OUT' : 'IN OUT'} ${p.type}`)
      .join(', ');
    const head = routine === 'function'
      ? `CREATE OR REPLACE FUNCTION ${dquote(name)}${paramSQL ? `(${paramSQL})` : ''}\nRETURN ${returnType || 'NUMBER'}${deterministic ? '\nDETERMINISTIC' : ''}`
      : `CREATE OR REPLACE PROCEDURE ${dquote(name)}${paramSQL ? `(${paramSQL})` : ''}`;
    return `${head}\nAS\n${body}`;
  },
  buildDropRoutineSQL(routine, name) {
    const verb = routine === 'function' ? 'FUNCTION' : 'PROCEDURE';
    return `BEGIN EXECUTE IMMEDIATE 'DROP ${verb} ${dquote(name)}'; EXCEPTION WHEN OTHERS THEN NULL; END;`;
  },
  literalFor: defaultLiteralFor,
  buildFunctionCallSQL(name, args) {
    return `SELECT ${dquote(name)}(${args.join(', ')}) AS result FROM DUAL`;
  },
  buildProcedureCallSQL(name, params, values) {
    const inParams = params.filter((p) => p.mode === 'IN' || p.mode === 'INOUT');
    const args = inParams.map((p) => defaultLiteralFor(p.type, values[p.name.trim()] ?? ''));
    return {
      setUp: '',
      call: `BEGIN ${dquote(name)}(${args.join(', ')}); END;`,
      readBack: ''
    };
  },
  defaultBody(routine) {
    return routine === 'function'
      ? `BEGIN\n  -- 在这里写 PL/SQL 函数体\n  RETURN 0;\nEND`
      : `BEGIN\n  -- 在这里写 PL/SQL 过程体\n  NULL;\nEND`;
  }
};

const NO_ROUTINE: RoutineDialect = {
  supportsFunctions: false,
  supportsProcedures: false,
  hasReturns: false,
  supportsOutParams: false,
  supportsDeterministic: false,
  supportsSqlSecurity: false,
  quote: (s) => s,
  fetchRoutineMetaSQL: () => ({ sql: '' }),
  fetchRoutineParamsSQL: () => ({ sql: '' }),
  fetchRoutineBodySQL: () => ({ sql: '', column: 'ddl' }),
  buildCreateRoutineSQL: () => '',
  buildDropRoutineSQL: () => '',
  literalFor: defaultLiteralFor,
  buildFunctionCallSQL: () => '',
  buildProcedureCallSQL: () => ({ setUp: '', call: '', readBack: '' }),
  defaultBody: () => ''
};

export function getRoutineDialect(type: DbType | undefined): RoutineDialect {
  switch (type) {
    case 'MySQL':
    case 'MariaDB': return MYSQL_ROUTINE;
    case 'PostgreSQL': return POSTGRES_ROUTINE;
    case 'SQL Server': return MSSQL_ROUTINE;
    case 'Oracle': return ORACLE_ROUTINE;
    case 'SQLite':
    case 'ClickHouse':
    case 'MongoDB':
    case 'Redis':
    case 'Cassandra':
    default: return NO_ROUTINE;
  }
}

// 一些通用类型清单（根据方言切换）
export function paramTypesFor(type: DbType | undefined): string[] {
  switch (type) {
    case 'MySQL':
    case 'MariaDB':
      return ['INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'VARCHAR(255)', 'CHAR(50)', 'TEXT', 'DECIMAL(10,2)', 'FLOAT', 'DOUBLE', 'DATETIME', 'DATE', 'TIME', 'TIMESTAMP', 'BOOLEAN', 'JSON', 'BLOB'];
    case 'PostgreSQL':
      return ['integer', 'bigint', 'smallint', 'text', 'varchar(255)', 'char(50)', 'numeric(10,2)', 'real', 'double precision', 'boolean', 'date', 'timestamp', 'timestamptz', 'json', 'jsonb', 'uuid', 'bytea'];
    case 'SQL Server':
      return ['INT', 'BIGINT', 'SMALLINT', 'TINYINT', 'NVARCHAR(255)', 'VARCHAR(255)', 'NCHAR(50)', 'CHAR(50)', 'NTEXT', 'TEXT', 'DECIMAL(10,2)', 'FLOAT', 'REAL', 'BIT', 'DATETIME', 'DATE', 'TIME', 'UNIQUEIDENTIFIER', 'VARBINARY(MAX)'];
    case 'Oracle':
      return ['NUMBER', 'NUMBER(10)', 'NUMBER(10,2)', 'VARCHAR2(255)', 'CHAR(50)', 'CLOB', 'DATE', 'TIMESTAMP', 'BLOB', 'RAW(2000)'];
    case 'Snowflake':
      return ['NUMBER(38,0)', 'NUMBER(10,2)', 'INT', 'BIGINT', 'FLOAT', 'DOUBLE', 'BOOLEAN', 'VARCHAR(255)', 'STRING', 'TEXT', 'DATE', 'TIME', 'TIMESTAMP', 'TIMESTAMP_LTZ', 'TIMESTAMP_NTZ', 'TIMESTAMP_TZ', 'BINARY', 'VARIANT', 'OBJECT', 'ARRAY'];
    default:
      return ['INT', 'VARCHAR(255)', 'TEXT', 'DECIMAL(10,2)', 'DATETIME', 'BOOLEAN'];
  }
}


// =============================================================================
// EXPLAIN / 剖析
// =============================================================================

/**
 * 给一段 SELECT 包装成对应数据库的 EXPLAIN 形式。
 * 调用方应当只在 SELECT 类查询上调用本函数；DML 也支持 EXPLAIN，但有些版本会真的执行更新。
 */
export function explainSQL(type: DbType | undefined, sql: string, mode: 'plain' | 'analyze' = 'plain'): string {
  const trimmed = sql.trim().replace(/;\s*$/, '');
  switch (type) {
    case 'MySQL':
    case 'MariaDB':
      // MySQL 8 / MariaDB：EXPLAIN ANALYZE 仅 8.0.18+；EXPLAIN FORMAT=JSON 跨版本兼容
      return mode === 'analyze' ? `EXPLAIN ANALYZE ${trimmed}` : `EXPLAIN FORMAT=JSON ${trimmed}`;
    case 'PostgreSQL':
      return mode === 'analyze' ? `EXPLAIN (ANALYZE true, BUFFERS true, FORMAT JSON) ${trimmed}` : `EXPLAIN (FORMAT JSON) ${trimmed}`;
    case 'SQL Server':
      // T-SQL：用 SET SHOWPLAN_XML 或 SET STATISTICS XML；这里返回多语句，调用方 executeScript 即可
      return mode === 'analyze'
        ? `SET STATISTICS XML ON; ${trimmed}; SET STATISTICS XML OFF;`
        : `SET SHOWPLAN_XML ON; ${trimmed}; SET SHOWPLAN_XML OFF;`;
    case 'Oracle':
      return `EXPLAIN PLAN FOR ${trimmed}`;
    case 'SQLite':
      return mode === 'analyze' ? `EXPLAIN QUERY PLAN ${trimmed}` : `EXPLAIN ${trimmed}`;
    case 'ClickHouse':
      return mode === 'analyze' ? `EXPLAIN PIPELINE ${trimmed}` : `EXPLAIN ${trimmed}`;
    case 'Cassandra':
      return `TRACING ON; ${trimmed}; TRACING OFF;`;
    case 'Snowflake':
      return mode === 'analyze' ? `EXPLAIN USING TEXT ${trimmed}` : `EXPLAIN USING JSON ${trimmed}`;
    default:
      return trimmed; // MongoDB/Redis 等不支持
  }
}

/** 该方言是否支持 EXPLAIN */
export function supportsExplain(type: DbType | undefined): boolean {
  return type !== undefined && type !== 'MongoDB' && type !== 'Redis';
}


// =============================================================================
// 数据网格用：分页 / 排序 / 筛选 / 行级 CRUD
// =============================================================================

/** 标识符引号（按方言走，与 ViewDialect.quote 共享） */
export function quoteIdent(type: DbType | undefined, name: string): string {
  switch (type) {
    case 'MySQL':
    case 'MariaDB':
    case 'ClickHouse':
      return '`' + name.replace(/`/g, '``') + '`';
    case 'SQL Server':
      return '[' + name.replace(/\]/g, ']]') + ']';
    case 'PostgreSQL':
    case 'SQLite':
    case 'Oracle':
    case 'Cassandra':
    case 'Snowflake':
    default:
      return '"' + name.replace(/"/g, '""') + '"';
  }
}

/** 字符串字面量 escape */
export function quoteLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (value instanceof Date) {
    const iso = value.toISOString().replace('T', ' ').slice(0, 19);
    return "'" + iso + "'";
  }
  // Buffer / Uint8Array：按 SQL 习惯用 0xHEX
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return '0x' + (value as Buffer).toString('hex');
  }
  // 其他都按字符串处理
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

/** 把 schema.table 形式的表名拆开后再 quote。 */
function quoteTableFqn(type: DbType | undefined, db: string | undefined, table: string): string {
  // table 内部本身可能就是 "schema.table" 形式（如 PG），按 . 拆开后逐段 quote
  const parts = table.includes('.') ? table.split('.') : (db ? [db, table] : [table]);
  return parts.map((p) => quoteIdent(type, p)).join('.');
}

/** 构造分页 SELECT。NULL 排序行为在 PG/Oracle 与 MySQL 不同，这里使用各自默认。 */
export function buildPagedSelectSQL(opts: {
  type: DbType | undefined;
  db?: string;
  table: string;
  /** [{column, dir}] 数组，按顺序拼到 ORDER BY */
  orderBy?: { column: string; dir: 'asc' | 'desc' }[];
  /** WHERE 子句（已是 SQL 文本，调用方负责安全） */
  whereClause?: string;
  limit: number;
  offset: number;
}): string {
  const { type, db, table, orderBy, whereClause, limit, offset } = opts;
  const fqn = quoteTableFqn(type, db, table);
  const where = whereClause ? ` WHERE ${whereClause}` : '';
  const order = orderBy && orderBy.length > 0
    ? ' ORDER BY ' + orderBy.map((o) => `${quoteIdent(type, o.column)} ${o.dir.toUpperCase()}`).join(', ')
    : '';
  // 不同方言 OFFSET 语法
  switch (type) {
    case 'SQL Server':
    case 'Oracle': {
      // Oracle/SQL Server：必须有 ORDER BY 才能 OFFSET FETCH（实际项目中 SQL Server 12+ / Oracle 12c+）
      const safeOrder = order || ' ORDER BY 1';
      return `SELECT * FROM ${fqn}${where}${safeOrder} OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`;
    }
    case 'Cassandra':
      // Cassandra 不支持 OFFSET，调用方应避免；这里简单 LIMIT
      return `SELECT * FROM ${fqn}${where}${order} LIMIT ${limit + offset}`;
    default:
      return `SELECT * FROM ${fqn}${where}${order} LIMIT ${limit} OFFSET ${offset}`;
  }
}

/** 构造对应 COUNT(*) 查询，用于服务端总行数。 */
export function buildCountSQL(type: DbType | undefined, db: string | undefined, table: string, whereClause?: string): string {
  const fqn = quoteTableFqn(type, db, table);
  const where = whereClause ? ` WHERE ${whereClause}` : '';
  return `SELECT COUNT(*) AS c FROM ${fqn}${where}`;
}

/** 构造 WHERE 子句（用在筛选 / 行匹配）：每列等于一个字面量；NULL 用 IS NULL。 */
export function buildEqualsClause(type: DbType | undefined, snapshot: Record<string, unknown>, columns: string[]): string {
  return columns.map((col) => {
    const v = snapshot[col];
    const id = quoteIdent(type, col);
    if (v === null || v === undefined) return `${id} IS NULL`;
    return `${id} = ${quoteLiteral(v)}`;
  }).join(' AND ');
}

/** 构造 LIKE 筛选（任意列），按文本搜索常见列。 */
export function buildLikeClause(type: DbType | undefined, columns: string[], keyword: string): string {
  if (!keyword) return '';
  const literal = quoteLiteral(`%${keyword}%`);
  // SQL Server 不支持 ILIKE；MySQL LIKE 默认大小写不敏感（依字符集而定）
  const op = type === 'PostgreSQL' ? 'ILIKE' : 'LIKE';
  // 用 CAST(col AS CHAR) 防止数值列报错（不同数据库 cast 名字不一）
  const cast = (col: string) => {
    const id = quoteIdent(type, col);
    if (type === 'PostgreSQL') return `CAST(${id} AS TEXT)`;
    if (type === 'SQL Server') return `CAST(${id} AS NVARCHAR(MAX))`;
    if (type === 'Oracle') return `TO_CHAR(${id})`;
    return `CAST(${id} AS CHAR)`;
  };
  return columns.map((c) => `${cast(c)} ${op} ${literal}`).join(' OR ');
}

/** 行级 UPDATE：用 snapshot（任意列等值）作为 WHERE，加 LIMIT 1 防误更新。
 *  Oracle / SQL Server / SQLite 不支持 UPDATE ... LIMIT，调用方应告知用户慎用。 */
export function buildUpdateSQL(opts: {
  type: DbType | undefined;
  db?: string;
  table: string;
  changes: Record<string, unknown>;
  whereSnapshot: Record<string, unknown>;
  whereCols: string[];
}): string {
  const { type, db, table, changes, whereSnapshot, whereCols } = opts;
  const fqn = quoteTableFqn(type, db, table);
  const setCols = Object.keys(changes);
  const set = setCols.map((c) => `${quoteIdent(type, c)} = ${quoteLiteral(changes[c])}`).join(', ');
  const where = buildEqualsClause(type, whereSnapshot, whereCols);
  // MySQL/MariaDB 支持 LIMIT 1，对 PG/Oracle/SQLServer/SQLite 用 ROWID/CTID 等手段较复杂；
  // 这里取保守做法：MySQL 加 LIMIT 1，其它不加。前端会在调用前用 COUNT 校验匹配数量。
  const limit = (type === 'MySQL' || type === 'MariaDB') ? ' LIMIT 1' : '';
  return `UPDATE ${fqn} SET ${set} WHERE ${where}${limit}`;
}

/** 行级 DELETE：同上 */
export function buildDeleteSQL(opts: {
  type: DbType | undefined;
  db?: string;
  table: string;
  whereSnapshot: Record<string, unknown>;
  whereCols: string[];
}): string {
  const { type, db, table, whereSnapshot, whereCols } = opts;
  const fqn = quoteTableFqn(type, db, table);
  const where = buildEqualsClause(type, whereSnapshot, whereCols);
  const limit = (type === 'MySQL' || type === 'MariaDB') ? ' LIMIT 1' : '';
  return `DELETE FROM ${fqn} WHERE ${where}${limit}`;
}

/** 在 UPDATE/DELETE 之前用 COUNT 校验唯一性，避免误改多行 */
export function buildMatchCountSQL(opts: {
  type: DbType | undefined;
  db?: string;
  table: string;
  whereSnapshot: Record<string, unknown>;
  whereCols: string[];
}): string {
  const { type, db, table, whereSnapshot, whereCols } = opts;
  const fqn = quoteTableFqn(type, db, table);
  return `SELECT COUNT(*) AS c FROM ${fqn} WHERE ${buildEqualsClause(type, whereSnapshot, whereCols)}`;
}

// =============================================================================
// 列类型分析（用于网格里挑选合适的编辑器控件）
// =============================================================================

export type CellInputKind = 'string' | 'number' | 'boolean' | 'date' | 'datetime' | 'time' | 'json' | 'binary' | 'enum' | 'set' | 'text';

export interface CellInputMeta {
  kind: CellInputKind;
  /** enum 选项，如 enum('a','b','c') 解析出来 */
  options?: string[];
  /** 是否多行（TEXT/CLOB） */
  multiline?: boolean;
  /** 长度限制（用于 varchar） */
  maxLength?: number;
}

/** 把列原始类型字符串识别成编辑器需要的 kind */
export function inferCellInput(rawType: string | undefined): CellInputMeta {
  if (!rawType) return { kind: 'string' };
  const t = String(rawType).trim().toLowerCase();

  // ENUM('a','b',...) → 解析选项
  const enumMatch = t.match(/^enum\s*\(\s*(.+)\s*\)$/i);
  if (enumMatch) {
    const opts = enumMatch[1].split(',').map((s) => s.trim().replace(/^'(.*)'$/, '$1'));
    return { kind: 'enum', options: opts };
  }
  const setMatch = t.match(/^set\s*\(\s*(.+)\s*\)$/i);
  if (setMatch) {
    const opts = setMatch[1].split(',').map((s) => s.trim().replace(/^'(.*)'$/, '$1'));
    return { kind: 'set', options: opts };
  }

  if (/^(boolean|bool|bit\b|bit\(1\))/.test(t)) return { kind: 'boolean' };
  if (/^(tinyint\(1\))/.test(t)) return { kind: 'boolean' }; // MySQL 习惯
  if (/^(int|bigint|smallint|tinyint|mediumint|integer|number|float|double|real|numeric|decimal)/.test(t)) {
    return { kind: 'number' };
  }
  if (/^(json|jsonb)/.test(t)) return { kind: 'json' };
  if (/^(blob|longblob|mediumblob|tinyblob|bytea|varbinary|binary|image|raw)/.test(t)) return { kind: 'binary' };
  if (/^datetime|timestamp/.test(t)) return { kind: 'datetime' };
  if (/^date\b/.test(t)) return { kind: 'date' };
  if (/^time\b/.test(t)) return { kind: 'time' };
  if (/^(text|longtext|mediumtext|tinytext|clob|ntext)/.test(t)) return { kind: 'text', multiline: true };

  // varchar(N) / char(N) → 取 N
  const lenMatch = t.match(/^(?:varchar|nvarchar|char|nchar|character varying)\s*\(\s*(\d+)\s*\)/);
  if (lenMatch) return { kind: 'string', maxLength: Number(lenMatch[1]) };

  return { kind: 'string' };
}


// =============================================================================
// 跨数据库 DDL 帮助：表创建 / 删除 / 截断 / 列类型映射
// =============================================================================

/**
 * 把一个标准化的列类型字符串（来自源数据库的 type 字段）映射到目标方言的等价类型。
 * 核心思路：先识别成 CellInputKind，再按目标方言挑一个最接近的类型。
 *
 * 注意：这只是"能用"级别的映射，不替代精细的人工迁移。
 */
export function mapColumnTypeToDialect(srcRawType: string, target: DbType | undefined): string {
  const meta = inferCellInput(srcRawType);
  const raw = String(srcRawType).trim();
  const lower = raw.toLowerCase();

  // 如果源方言 == 目标方言（粗略判断）：保留原样
  // 调用方会传具体目标，我们只是在不同时尝试映射。

  switch (target) {
    case 'MySQL':
    case 'MariaDB': {
      switch (meta.kind) {
        case 'boolean': return 'TINYINT(1)';
        case 'json': return 'JSON';
        case 'binary': return /large|long/.test(lower) ? 'LONGBLOB' : 'BLOB';
        case 'date': return 'DATE';
        case 'datetime': return /timestamp/.test(lower) ? 'TIMESTAMP' : 'DATETIME';
        case 'time': return 'TIME';
        case 'text': return /long/.test(lower) ? 'LONGTEXT' : 'TEXT';
        case 'enum': return raw; // ENUM('a','b',...) MySQL 自身就懂
        case 'set': return raw;
        case 'number':
          if (/bigint/.test(lower)) return 'BIGINT';
          if (/smallint|int2/.test(lower)) return 'SMALLINT';
          if (/tinyint|int1/.test(lower)) return 'TINYINT';
          if (/decimal|numeric|number/.test(lower)) {
            const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
            return m ? `DECIMAL(${m[1]},${m[2]})` : 'DECIMAL(20,6)';
          }
          if (/float|real/.test(lower)) return 'FLOAT';
          if (/double|float8/.test(lower)) return 'DOUBLE';
          return 'INT';
        case 'string': {
          const len = meta.maxLength ?? 255;
          return `VARCHAR(${len})`;
        }
        default: return raw;
      }
    }

    case 'PostgreSQL': {
      switch (meta.kind) {
        case 'boolean': return 'boolean';
        case 'json': return 'jsonb';
        case 'binary': return 'bytea';
        case 'date': return 'date';
        case 'datetime': return /timestamp.*tz|with\s+time\s+zone/.test(lower) ? 'timestamptz' : 'timestamp';
        case 'time': return 'time';
        case 'text': return 'text';
        case 'enum':
        case 'set':
          return 'text'; // PG 没有同名 enum/set；用 text + check 约束更复杂，这里降级
        case 'number':
          if (/bigint|int8/.test(lower)) return 'bigint';
          if (/smallint|int2/.test(lower)) return 'smallint';
          if (/tinyint|int1/.test(lower)) return 'smallint';
          if (/decimal|numeric|number/.test(lower)) {
            const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
            return m ? `numeric(${m[1]},${m[2]})` : 'numeric';
          }
          if (/float|real/.test(lower)) return 'real';
          if (/double|float8/.test(lower)) return 'double precision';
          return 'integer';
        case 'string': {
          const len = meta.maxLength ?? 255;
          return `varchar(${len})`;
        }
        default: return raw;
      }
    }

    case 'SQL Server': {
      switch (meta.kind) {
        case 'boolean': return 'BIT';
        case 'json': return 'NVARCHAR(MAX)'; // T-SQL 无原生 JSON 类型
        case 'binary': return 'VARBINARY(MAX)';
        case 'date': return 'DATE';
        case 'datetime': return 'DATETIME2';
        case 'time': return 'TIME';
        case 'text': return 'NVARCHAR(MAX)';
        case 'enum':
        case 'set': return 'NVARCHAR(255)';
        case 'number':
          if (/bigint|int8/.test(lower)) return 'BIGINT';
          if (/smallint|int2/.test(lower)) return 'SMALLINT';
          if (/tinyint|int1/.test(lower)) return 'TINYINT';
          if (/decimal|numeric|number/.test(lower)) {
            const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
            return m ? `DECIMAL(${m[1]},${m[2]})` : 'DECIMAL(20,6)';
          }
          if (/float|real/.test(lower)) return 'REAL';
          if (/double|float8/.test(lower)) return 'FLOAT';
          return 'INT';
        case 'string': {
          const len = meta.maxLength ?? 255;
          return `NVARCHAR(${len})`;
        }
        default: return raw;
      }
    }

    case 'Oracle': {
      switch (meta.kind) {
        case 'boolean': return 'NUMBER(1)';
        case 'json': return 'CLOB';
        case 'binary': return 'BLOB';
        case 'date': return 'DATE';
        case 'datetime': return 'TIMESTAMP';
        case 'time': return 'TIMESTAMP';
        case 'text': return 'CLOB';
        case 'enum':
        case 'set': return 'VARCHAR2(255)';
        case 'number':
          if (/bigint/.test(lower)) return 'NUMBER(19)';
          if (/smallint/.test(lower)) return 'NUMBER(5)';
          if (/tinyint/.test(lower)) return 'NUMBER(3)';
          if (/decimal|numeric/.test(lower)) {
            const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
            return m ? `NUMBER(${m[1]},${m[2]})` : 'NUMBER(20,6)';
          }
          if (/float|real|double/.test(lower)) return 'BINARY_DOUBLE';
          return 'NUMBER(10)';
        case 'string': {
          const len = meta.maxLength ?? 255;
          return `VARCHAR2(${len})`;
        }
        default: return raw;
      }
    }

    case 'SQLite': {
      // SQLite 是动态类型亲和，给出大致分类即可
      switch (meta.kind) {
        case 'boolean':
        case 'number': return /decimal|numeric|float|double|real/.test(lower) ? 'REAL' : 'INTEGER';
        case 'binary': return 'BLOB';
        case 'json': return 'TEXT';
        case 'date':
        case 'datetime':
        case 'time': return 'TEXT';
        default: return 'TEXT';
      }
    }

    case 'ClickHouse': {
      switch (meta.kind) {
        case 'boolean': return 'UInt8';
        case 'binary': return 'String';
        case 'json': return 'String';
        case 'date': return 'Date';
        case 'datetime': return 'DateTime';
        case 'time': return 'String';
        case 'text': return 'String';
        case 'enum': return raw; // CH 有 Enum8/Enum16，但语法不同；保留源原文
        case 'number':
          if (/bigint/.test(lower)) return 'Int64';
          if (/smallint/.test(lower)) return 'Int16';
          if (/tinyint/.test(lower)) return 'Int8';
          if (/decimal|numeric/.test(lower)) {
            const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
            return m ? `Decimal(${m[1]},${m[2]})` : 'Decimal(20,6)';
          }
          if (/double|float8/.test(lower)) return 'Float64';
          if (/float|real/.test(lower)) return 'Float32';
          return 'Int32';
        case 'string': return 'String';
        default: return 'String';
      }
    }

    case 'Snowflake': {
      // Snowflake 是高度动态类型；NUMBER 几乎可表达全部数值，VARCHAR 默认无长度上限
      switch (meta.kind) {
        case 'boolean': return 'BOOLEAN';
        case 'json': return 'VARIANT';
        case 'binary': return 'BINARY';
        case 'date': return 'DATE';
        case 'datetime': return /timestamp.*tz|with\s+time\s+zone/.test(lower) ? 'TIMESTAMP_TZ' : 'TIMESTAMP_NTZ';
        case 'time': return 'TIME';
        case 'text': return 'TEXT';
        case 'enum':
        case 'set': return 'VARCHAR(255)';
        case 'number':
          if (/decimal|numeric|number/.test(lower)) {
            const m = lower.match(/\((\d+)\s*,\s*(\d+)\)/);
            return m ? `NUMBER(${m[1]},${m[2]})` : 'NUMBER(38,0)';
          }
          if (/bigint|int8/.test(lower)) return 'NUMBER(19,0)';
          if (/smallint|int2/.test(lower)) return 'NUMBER(5,0)';
          if (/tinyint|int1/.test(lower)) return 'NUMBER(3,0)';
          if (/float|real/.test(lower)) return 'FLOAT';
          if (/double|float8/.test(lower)) return 'DOUBLE';
          return 'NUMBER(38,0)';
        case 'string': {
          const len = meta.maxLength ?? 0;
          return len > 0 ? `VARCHAR(${len})` : 'VARCHAR';
        }
        default: return 'VARCHAR';
      }
    }

    case 'Cassandra':
    case 'MongoDB':
    case 'Redis':
    default:
      // 这些不参与跨库表传输；保留原文
      return raw;
  }
}

export interface ColumnSpec {
  name: string;
  type: string;
  nullable: boolean;
  pk?: boolean;
  defaultValue?: string | null;
  comment?: string;
}

/** 跨方言生成 CREATE TABLE 语句 */
export function buildCreateTableForDialect(opts: {
  type: DbType | undefined;
  db?: string;
  table: string;
  columns: ColumnSpec[];
  /** 主键列，如未在 columns 中标注 pk 时使用 */
  primaryKey?: string[];
  ifNotExists?: boolean;
}): string {
  const { type, db, table, columns, ifNotExists } = opts;
  const fqn = (db ? `${quoteIdent(type, db)}.` : '') + quoteIdent(type, table);
  const lines: string[] = [];
  for (const c of columns) {
    const targetType = mapColumnTypeToDialect(c.type, type);
    const nullPart = c.nullable ? '' : ' NOT NULL';
    const defPart = c.defaultValue != null && c.defaultValue !== '' ? ` DEFAULT ${c.defaultValue}` : '';
    lines.push(`  ${quoteIdent(type, c.name)} ${targetType}${nullPart}${defPart}`);
  }
  const pkCols = (opts.primaryKey ?? columns.filter((c) => c.pk).map((c) => c.name));
  if (pkCols.length > 0) {
    lines.push(`  PRIMARY KEY (${pkCols.map((p) => quoteIdent(type, p)).join(', ')})`);
  }

  // IF NOT EXISTS：MySQL/PG/SQLite/CH/Snowflake 都支持；SQL Server / Oracle 不直接支持
  let head: string;
  if (ifNotExists && (type === 'MySQL' || type === 'MariaDB' || type === 'PostgreSQL' || type === 'SQLite' || type === 'ClickHouse' || type === 'Snowflake')) {
    head = `CREATE TABLE IF NOT EXISTS ${fqn}`;
  } else {
    head = `CREATE TABLE ${fqn}`;
  }
  // 加上引擎选项（仅 MySQL）
  const tail = (type === 'MySQL' || type === 'MariaDB') ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' : '';
  return `${head} (\n${lines.join(',\n')}\n)${tail};`;
}

/** 跨方言 DROP TABLE 语句 */
export function buildDropTableForDialect(type: DbType | undefined, db: string | undefined, table: string, ifExists = true): string {
  const fqn = (db ? `${quoteIdent(type, db)}.` : '') + quoteIdent(type, table);
  if (type === 'Oracle') {
    // Oracle 没有 DROP TABLE IF EXISTS；用匿名块吞 ORA-00942
    return ifExists
      ? `BEGIN EXECUTE IMMEDIATE 'DROP TABLE ${fqn} CASCADE CONSTRAINTS'; EXCEPTION WHEN OTHERS THEN IF SQLCODE != -942 THEN RAISE; END IF; END;`
      : `DROP TABLE ${fqn} CASCADE CONSTRAINTS`;
  }
  if (type === 'SQL Server') {
    return ifExists
      ? `IF OBJECT_ID(N'${table.replace(/'/g, "''")}', N'U') IS NOT NULL DROP TABLE ${fqn};`
      : `DROP TABLE ${fqn};`;
  }
  return `DROP TABLE ${ifExists ? 'IF EXISTS ' : ''}${fqn};`;
}

/** 跨方言 TRUNCATE / 清空表（不支持时回退到 DELETE） */
export function buildClearTableForDialect(type: DbType | undefined, db: string | undefined, table: string): string {
  const fqn = (db ? `${quoteIdent(type, db)}.` : '') + quoteIdent(type, table);
  // ClickHouse 不支持 TRUNCATE in some versions；Cassandra 用 TRUNCATE TABLE 但语义不同
  if (type === 'Cassandra') return `TRUNCATE TABLE ${fqn}`;
  if (type === 'SQLite') return `DELETE FROM ${fqn}`; // SQLite 没有 TRUNCATE
  return `TRUNCATE TABLE ${fqn}`;
}

/** 列差异：用于结构同步的 ALTER 生成 */
export interface ColumnDiff {
  /** 仅存在于源 */
  added: ColumnSpec[];
  /** 仅存在于目标，需删除 */
  removed: ColumnSpec[];
  /** 同名但类型 / nullable / default 等不同 */
  changed: { src: ColumnSpec; tgt: ColumnSpec }[];
}

export function diffColumns(srcCols: ColumnSpec[], tgtCols: ColumnSpec[]): ColumnDiff {
  const tgtByName = new Map(tgtCols.map((c) => [c.name.toLowerCase(), c]));
  const srcByName = new Map(srcCols.map((c) => [c.name.toLowerCase(), c]));
  const added: ColumnSpec[] = [];
  const removed: ColumnSpec[] = [];
  const changed: { src: ColumnSpec; tgt: ColumnSpec }[] = [];
  for (const s of srcCols) {
    const t = tgtByName.get(s.name.toLowerCase());
    if (!t) added.push(s);
    else {
      const norm = (c: ColumnSpec) => `${c.type.toLowerCase().replace(/\s+/g, '')}|${c.nullable}|${(c.defaultValue ?? '').toLowerCase()}`;
      if (norm(s) !== norm(t)) changed.push({ src: s, tgt: t });
    }
  }
  for (const t of tgtCols) {
    if (!srcByName.has(t.name.toLowerCase())) removed.push(t);
  }
  return { added, removed, changed };
}

/** 生成把目标列差异同步到源的 ALTER TABLE 语句序列 */
export function buildAlterFromDiff(opts: {
  type: DbType | undefined;
  db?: string;
  table: string;
  diff: ColumnDiff;
  /** 是否允许删除目标多出来的列（破坏性） */
  allowDropColumns: boolean;
}): string[] {
  const { type, db, table, diff, allowDropColumns } = opts;
  const fqn = (db ? `${quoteIdent(type, db)}.` : '') + quoteIdent(type, table);
  const out: string[] = [];

  for (const c of diff.added) {
    const t = mapColumnTypeToDialect(c.type, type);
    const nullPart = c.nullable ? '' : ' NOT NULL';
    const defPart = c.defaultValue != null && c.defaultValue !== '' ? ` DEFAULT ${c.defaultValue}` : '';
    out.push(`ALTER TABLE ${fqn} ADD COLUMN ${quoteIdent(type, c.name)} ${t}${nullPart}${defPart};`);
  }

  for (const c of diff.changed) {
    const t = mapColumnTypeToDialect(c.src.type, type);
    const nullPart = c.src.nullable ? '' : ' NOT NULL';
    const defPart = c.src.defaultValue != null && c.src.defaultValue !== '' ? ` DEFAULT ${c.src.defaultValue}` : '';
    if (type === 'MySQL' || type === 'MariaDB') {
      out.push(`ALTER TABLE ${fqn} MODIFY COLUMN ${quoteIdent(type, c.src.name)} ${t}${nullPart}${defPart};`);
    } else if (type === 'PostgreSQL') {
      out.push(`ALTER TABLE ${fqn} ALTER COLUMN ${quoteIdent(type, c.src.name)} TYPE ${t};`);
      out.push(`ALTER TABLE ${fqn} ALTER COLUMN ${quoteIdent(type, c.src.name)} ${c.src.nullable ? 'DROP NOT NULL' : 'SET NOT NULL'};`);
      if (c.src.defaultValue != null && c.src.defaultValue !== '') {
        out.push(`ALTER TABLE ${fqn} ALTER COLUMN ${quoteIdent(type, c.src.name)} SET DEFAULT ${c.src.defaultValue};`);
      } else {
        out.push(`ALTER TABLE ${fqn} ALTER COLUMN ${quoteIdent(type, c.src.name)} DROP DEFAULT;`);
      }
    } else if (type === 'SQL Server') {
      out.push(`ALTER TABLE ${fqn} ALTER COLUMN ${quoteIdent(type, c.src.name)} ${t}${nullPart};`);
    } else if (type === 'Oracle') {
      out.push(`ALTER TABLE ${fqn} MODIFY (${quoteIdent(type, c.src.name)} ${t}${defPart} ${c.src.nullable ? 'NULL' : 'NOT NULL'});`);
    } else {
      // SQLite / CH 等：不支持类型变更，给出注释让用户手动处理
      out.push(`-- TODO: ${type} 不支持直接 ALTER COLUMN，请手动迁移列 ${c.src.name}`);
    }
  }

  if (allowDropColumns) {
    for (const c of diff.removed) {
      out.push(`ALTER TABLE ${fqn} DROP COLUMN ${quoteIdent(type, c.name)};`);
    }
  }

  return out;
}
