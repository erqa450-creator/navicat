/**
 * SQL 代码段。每段使用 `${1:placeholder}` 这种 Tabstop 风格的占位符，
 * 在插入前做一次性替换；为保持轻量，不做交互式 tabstop 跳转，
 * 但所有 `${1:xxx}` 会被替换为 `xxx`，方便用户继续编辑。
 */

export interface SnippetGroup {
  group: string;
  items: { key: string; label: string; description?: string; body: string }[];
}

const SNIPPETS: SnippetGroup[] = [
  {
    group: '查询',
    items: [
      {
        key: 'select-all',
        label: 'SELECT * FROM',
        description: '查询整张表',
        body: 'SELECT *\nFROM ${1:table_name}\nWHERE ${2:1 = 1}\nLIMIT 100;'
      },
      {
        key: 'select-count',
        label: 'SELECT COUNT(*)',
        description: '统计行数',
        body: 'SELECT COUNT(*) AS total\nFROM ${1:table_name};'
      },
      {
        key: 'select-join',
        label: 'INNER JOIN',
        description: '两表联合',
        body: 'SELECT a.*, b.*\nFROM ${1:tbl_a} AS a\nINNER JOIN ${2:tbl_b} AS b ON a.${3:id} = b.${4:a_id}\nWHERE ${5:1 = 1}\nLIMIT 100;'
      },
      {
        key: 'select-group',
        label: 'GROUP BY 聚合',
        description: '按列分组聚合',
        body: 'SELECT ${1:col}, COUNT(*) AS cnt\nFROM ${2:table_name}\nGROUP BY ${1:col}\nORDER BY cnt DESC\nLIMIT 50;'
      }
    ]
  },
  {
    group: '修改数据',
    items: [
      {
        key: 'insert',
        label: 'INSERT INTO',
        body: "INSERT INTO ${1:table_name} (${2:col_a}, ${3:col_b})\nVALUES (${4:'value_a'}, ${5:'value_b'});"
      },
      {
        key: 'update',
        label: 'UPDATE',
        body: "UPDATE ${1:table_name}\nSET ${2:col} = ${3:'value'}\nWHERE ${4:id} = ${5:0};"
      },
      {
        key: 'delete',
        label: 'DELETE',
        body: 'DELETE FROM ${1:table_name}\nWHERE ${2:id} = ${3:0};'
      }
    ]
  },
  {
    group: 'DDL',
    items: [
      {
        key: 'create-table',
        label: 'CREATE TABLE',
        body: "CREATE TABLE ${1:table_name} (\n  id BIGINT NOT NULL AUTO_INCREMENT,\n  ${2:name} VARCHAR(255) NOT NULL,\n  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,\n  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,\n  PRIMARY KEY (id)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;"
      },
      {
        key: 'add-column',
        label: 'ALTER ADD COLUMN',
        body: 'ALTER TABLE ${1:table_name}\n  ADD COLUMN ${2:new_col} VARCHAR(255) NULL AFTER ${3:existing_col};'
      },
      {
        key: 'add-index',
        label: 'ALTER ADD INDEX',
        body: 'ALTER TABLE ${1:table_name}\n  ADD INDEX idx_${2:col} (${2:col});'
      },
      {
        key: 'drop-table',
        label: 'DROP TABLE',
        body: 'DROP TABLE IF EXISTS ${1:table_name};'
      }
    ]
  },
  {
    group: '事务 / 流程',
    items: [
      {
        key: 'tx',
        label: '事务块',
        body: 'START TRANSACTION;\n\n${1:-- 在这里写语句}\n\nCOMMIT;'
      },
      {
        key: 'if-exists',
        label: '若存在则更新否则插入',
        body: "INSERT INTO ${1:table_name} (${2:cols})\nVALUES (${3:vals})\nON DUPLICATE KEY UPDATE ${4:col} = VALUES(${4:col});"
      }
    ]
  },
  {
    group: 'MariaDB',
    items: [
      {
        key: 'mariadb-create-sequence',
        label: 'CREATE SEQUENCE（10.3+）',
        description: 'MariaDB 原生序列对象',
        body: 'CREATE SEQUENCE ${1:seq_name}\n  START WITH ${2:1}\n  INCREMENT BY ${3:1}\n  MINVALUE ${4:1}\n  MAXVALUE ${5:9223372036854775806}\n  CACHE ${6:1000}\n  NOCYCLE;'
      },
      {
        key: 'mariadb-next-value',
        label: 'NEXT VALUE FOR 序列',
        body: 'SELECT NEXT VALUE FOR ${1:seq_name} AS id;'
      },
      {
        key: 'mariadb-drop-sequence',
        label: 'DROP SEQUENCE',
        body: 'DROP SEQUENCE IF EXISTS ${1:seq_name};'
      },
      {
        key: 'mariadb-system-versioned',
        label: '系统版本化表（System-Versioned Table）',
        description: '10.3+：自动跟踪每行历史',
        body: "CREATE TABLE ${1:table_name} (\n  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,\n  ${2:name} VARCHAR(255),\n  valid_from TIMESTAMP(6) GENERATED ALWAYS AS ROW START,\n  valid_to TIMESTAMP(6) GENERATED ALWAYS AS ROW END,\n  PERIOD FOR SYSTEM_TIME(valid_from, valid_to)\n) WITH SYSTEM VERSIONING;"
      },
      {
        key: 'mariadb-asof',
        label: 'AS OF（查询历史版本）',
        body: "SELECT * FROM ${1:table_name}\nFOR SYSTEM_TIME AS OF TIMESTAMP '${2:2024-01-01 00:00:00}';"
      },
      {
        key: 'mariadb-json-table',
        label: 'JSON_TABLE（10.6+）',
        description: '把 JSON 数组展开为关系表',
        body: "SELECT j.*\nFROM ${1:table_name} t,\n  JSON_TABLE(t.${2:json_col}, '$[*]'\n    COLUMNS (\n      ${3:id} INT PATH '$.id',\n      ${4:name} VARCHAR(255) PATH '$.name'\n    )\n  ) AS j;"
      },
      {
        key: 'mariadb-window',
        label: 'ROW_NUMBER 窗口函数（10.2+）',
        body: 'SELECT ${1:col},\n  ROW_NUMBER() OVER (PARTITION BY ${2:group_col} ORDER BY ${3:order_col} DESC) AS rn\nFROM ${4:table_name};'
      },
      {
        key: 'mariadb-cte',
        label: 'WITH 公共表表达式（10.2.1+）',
        body: 'WITH ${1:cte_name} AS (\n  SELECT *\n  FROM ${2:source_table}\n  WHERE ${3:1 = 1}\n)\nSELECT *\nFROM ${1:cte_name}\nLIMIT 100;'
      },
      {
        key: 'mariadb-recursive-cte',
        label: '递归 WITH RECURSIVE',
        body: "WITH RECURSIVE ${1:tree} (id, parent_id, depth) AS (\n  SELECT id, parent_id, 0\n  FROM ${2:table_name}\n  WHERE parent_id IS NULL\n  UNION ALL\n  SELECT t.id, t.parent_id, tree.depth + 1\n  FROM ${2:table_name} t\n  INNER JOIN ${1:tree} ON t.parent_id = tree.id\n)\nSELECT * FROM ${1:tree};"
      },
      {
        key: 'mariadb-show-engines',
        label: 'SHOW ENGINES（查看引擎）',
        body: 'SHOW ENGINES;'
      },
      {
        key: 'mariadb-galera',
        label: 'Galera 集群状态',
        body: "SHOW STATUS LIKE 'wsrep_%';"
      },
      {
        key: 'mariadb-set-statement-timeout',
        label: 'SET STATEMENT 单次超时',
        description: 'MariaDB 独有：仅本条 SQL 生效，不影响会话',
        body: 'SET STATEMENT max_statement_time = ${1:60} FOR\n${2:SELECT * FROM big_table};'
      }
    ]
  },
  {
    group: 'MongoDB',
    items: [
      {
        key: 'mongo-find',
        label: 'find',
        description: 'mongosh：按条件查询',
        body: 'db.${1:collection}.find({ ${2:status}: ${3:"active"} }).limit(50)'
      },
      {
        key: 'mongo-find-sort',
        label: 'find + sort + skip',
        body: 'db.${1:collection}.find({}).sort({ ${2:created_at}: -1 }).skip(${3:0}).limit(${4:20})'
      },
      {
        key: 'mongo-insert',
        label: 'insertOne',
        body: 'db.${1:collection}.insertOne({\n  ${2:name}: ${3:"value"},\n  created_at: new Date()\n})'
      },
      {
        key: 'mongo-update',
        label: 'updateOne',
        body: 'db.${1:collection}.updateOne(\n  { ${2:_id}: ${3:"id"} },\n  { $set: { ${4:field}: ${5:"value"} } }\n)'
      },
      {
        key: 'mongo-delete',
        label: 'deleteMany',
        body: 'db.${1:collection}.deleteMany({ ${2:status}: ${3:"inactive"} })'
      },
      {
        key: 'mongo-aggregate',
        label: 'aggregate（分组聚合）',
        body: 'db.${1:collection}.aggregate([\n  { $match: { ${2:status}: ${3:"active"} } },\n  { $group: { _id: "$${4:role}", count: { $sum: 1 } } },\n  { $sort: { count: -1 } }\n])'
      },
      {
        key: 'mongo-aggregate-lookup',
        label: 'aggregate + $lookup（联表）',
        body: 'db.${1:orders}.aggregate([\n  { $lookup: {\n      from: "${2:users}",\n      localField: "${3:user_id}",\n      foreignField: "_id",\n      as: "user"\n  } },\n  { $unwind: { path: "$user", preserveNullAndEmptyArrays: true } },\n  { $limit: 100 }\n])'
      },
      {
        key: 'mongo-create-index',
        label: 'createIndex（unique）',
        body: 'db.${1:collection}.createIndex({ ${2:email}: 1 }, { unique: true, name: "ux_${2:email}" })'
      },
      {
        key: 'mongo-text-index',
        label: 'createIndex（text 全文）',
        body: 'db.${1:collection}.createIndex({ ${2:title}: "text", ${3:content}: "text" }, { default_language: "english" })'
      },
      {
        key: 'mongo-create-coll',
        label: 'createCollection（带校验器）',
        body: 'db.createCollection("${1:collection}", {\n  validator: {\n    $jsonSchema: {\n      bsonType: "object",\n      required: ["name"],\n      properties: {\n        name: { bsonType: "string" }\n      }\n    }\n  },\n  validationLevel: "strict"\n})'
      },
      {
        key: 'mongo-explain',
        label: 'explain（执行计划）',
        body: 'db.${1:collection}.find({ ${2:status}: ${3:"active"} }).explain("executionStats")'
      },
      {
        key: 'mongo-stats',
        label: 'collStats',
        body: 'db.runCommand({ collStats: "${1:collection}" })'
      }
    ]
  }
];

/** 把 `${1:xxx}` / `${1}` 这类占位符替换成默认文字，便于直接编辑。 */
export function expandSnippet(body: string): string {
  return body.replace(/\$\{(\d+)(?::([^}]*))?\}/g, (_, _idx, def) => def ?? '');
}

export default SNIPPETS;
