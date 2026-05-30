/**
 * 新建连接面板里展示的数据库类型清单。
 *
 * 真实驱动现在有 10 种（dbManager.ts → drivers/*.ts）：
 *   MySQL · MariaDB · PostgreSQL · SQLite · SQL Server · Oracle ·
 *   MongoDB · Redis · ClickHouse · Cassandra
 *
 * 支持级别说明：
 *   - 'complete'    ：使用上述 10 个驱动之一原生接入，列表/字段/索引/外键/CRUD/SQL 都可用
 *   - 'basic'       ：协议兼容，复用上述驱动；元数据/特性可能略有差异，但常见操作均可用
 *   - 'unsupported' ：尚未集成；卡片可见但不可选择，不会落入"假装能用"的陷阱
 *
 * `runtimeType` 才是真正发给主进程的类型字符串。这是必填字段（unsupported 除外），
 * 避免 “Microsoft SQL Server” → 主进程不识别 → 静默回退成 MySQL 那种 bug 复发。
 */

export type SupportLevel = 'complete' | 'basic' | 'unsupported';

/**
 * 云厂商分类。用于：
 *   - 在新建连接面板按厂商筛选（阿里云 / 腾讯云 / AWS / Azure / GCP）
 *   - UI 在卡片右上角打一个小徽标，避免一堆"基本支持"卡看起来都是同一种东西
 *   - 配置默认连接提示（云数据库都需要白名单 + 内网/外网端点的提示）
 */
export type CloudVendor =
  | 'aliyun'    // 阿里云
  | 'tencent'   // 腾讯云
  | 'aws'       // 亚马逊 AWS
  | 'azure'     // 微软 Azure
  | 'gcp'       // Google Cloud
  | 'oracle'    // Oracle Cloud
  | null;       // 非云厂商（自托管 / 通用产品）

/** 主进程实际能识别的连接类型（与 electron/drivers/types.ts 保持一致） */
export type RuntimeType =
  | 'MySQL'
  | 'MariaDB'
  | 'PostgreSQL'
  | 'SQLite'
  | 'SQL Server'
  | 'Oracle'
  | 'MongoDB'
  | 'Redis'
  | 'ClickHouse'
  | 'Cassandra'
  | 'Elasticsearch'
  | 'Snowflake';

export interface DbTypeInfo {
  /** 唯一 key */
  key: string;
  /** 显示名（卡片标题） */
  name: string;
  /** 支持程度 */
  support: SupportLevel;
  /**
   * 真实分发到的驱动类型。
   * - support === 'unsupported' 时为 null
   * - 其他情况下必须是 RuntimeType 之一
   */
  runtimeType: RuntimeType | null;
  /** 1~3 字符 monogram，作为头像图标 */
  monogram: string;
  /** 品牌色 */
  color: string;
  /** 默认端口，0 = 无 */
  defaultPort: number;
  /** 分类（用于二级筛选） */
  category?: 'sql' | 'nosql' | 'cloud' | 'analytics' | 'embedded' | 'cache';
  /**
   * 云厂商。`category === 'cloud'` 时强烈建议填，
   * 这样用户可以在筛选里按"阿里云 / 腾讯云"快速找到。
   * 自托管 / 通用产品留 null 即可。
   */
  vendor?: CloudVendor;
  /** 备注，列在卡片侧，提示用户限制条件 */
  hint?: string;
}

export const DB_TYPES: DbTypeInfo[] = [
  // ===========================================================================
  // 完全支持：拥有原生驱动
  // ===========================================================================
  { key: 'mysql', name: 'MySQL', support: 'complete', runtimeType: 'MySQL', monogram: 'M', color: '#3aa55a', defaultPort: 3306, category: 'sql' },
  { key: 'mariadb', name: 'MariaDB', support: 'complete', runtimeType: 'MariaDB', monogram: 'Ma', color: '#5a8d99', defaultPort: 3306, category: 'sql' },
  { key: 'postgresql', name: 'PostgreSQL', support: 'complete', runtimeType: 'PostgreSQL', monogram: 'Pg', color: '#336791', defaultPort: 5432, category: 'sql' },
  { key: 'oracle', name: 'Oracle', support: 'complete', runtimeType: 'Oracle', monogram: 'O', color: '#c74634', defaultPort: 1521, category: 'sql', hint: '使用 oracledb Thin 模式（无需 Instant Client）' },
  // 显示名是 "Microsoft SQL Server"，但 runtimeType 必须是 'SQL Server'
  { key: 'mssql', name: 'Microsoft SQL Server', support: 'complete', runtimeType: 'SQL Server', monogram: 'MS', color: '#cc2927', defaultPort: 1433, category: 'sql' },
  { key: 'sqlite', name: 'SQLite', support: 'complete', runtimeType: 'SQLite', monogram: 'Sl', color: '#003b57', defaultPort: 0, category: 'embedded' },
  { key: 'mongodb', name: 'MongoDB', support: 'complete', runtimeType: 'MongoDB', monogram: 'Mg', color: '#13aa52', defaultPort: 27017, category: 'nosql' },
  { key: 'redis', name: 'Redis', support: 'complete', runtimeType: 'Redis', monogram: 'R', color: '#a82e21', defaultPort: 6379, category: 'cache' },
  { key: 'clickhouse', name: 'ClickHouse', support: 'complete', runtimeType: 'ClickHouse', monogram: 'Ch', color: '#ffcc00', defaultPort: 8123, category: 'analytics', hint: '通过 HTTP 协议（@clickhouse/client）接入' },
  { key: 'cassandra', name: 'Apache Cassandra', support: 'complete', runtimeType: 'Cassandra', monogram: 'Cs', color: '#1287b1', defaultPort: 9042, category: 'nosql' },
  { key: 'elasticsearch', name: 'Elasticsearch', support: 'complete', runtimeType: 'Elasticsearch', monogram: 'Es', color: '#f9a72b', defaultPort: 9200, category: 'nosql', hint: '通过 HTTP/HTTPS 协议（@elastic/elasticsearch）接入' },
  { key: 'snowflake', name: 'Snowflake', support: 'complete', runtimeType: 'Snowflake', monogram: 'Sn', color: '#29b5e8', defaultPort: 443, category: 'analytics', hint: '通过官方 snowflake-sdk（HTTPS）接入；主机字段填 account 标识 (例如 myorg-myacct)' },

  // ===========================================================================
  // 基本支持：协议兼容，复用上述驱动；常见 CRUD/列表都可用
  // ===========================================================================
  // —— MySQL wire —— //
  { key: 'aurora_mysql', name: 'Amazon Aurora MySQL', support: 'basic', runtimeType: 'MySQL', monogram: 'Au', color: '#ff9900', defaultPort: 3306, category: 'cloud', vendor: 'aws', hint: '通过 MySQL 协议接入' },
  { key: 'tidb', name: 'TiDB', support: 'basic', runtimeType: 'MySQL', monogram: 'Ti', color: '#df1d29', defaultPort: 4000, category: 'sql', hint: '通过 MySQL 协议接入' },
  { key: 'singlestore', name: 'SingleStore', support: 'basic', runtimeType: 'MySQL', monogram: 'Ss', color: '#aa00ff', defaultPort: 3306, category: 'analytics', hint: '通过 MySQL 协议接入' },
  { key: 'oceanbase', name: 'OceanBase', support: 'basic', runtimeType: 'MySQL', monogram: 'Ob', color: '#1664ff', defaultPort: 2881, category: 'sql', hint: '通过 MySQL 协议接入；自托管 OceanBase（云版本见"阿里云 OceanBase"卡片）' },
  { key: 'doris', name: 'Apache Doris / StarRocks', support: 'basic', runtimeType: 'MySQL', monogram: 'Do', color: '#ed7c2f', defaultPort: 9030, category: 'analytics', hint: '通过 MySQL 协议接入' },
  // —— PostgreSQL wire —— //
  { key: 'aurora_pg', name: 'Amazon Aurora PostgreSQL', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'Ap', color: '#ff9900', defaultPort: 5432, category: 'cloud', vendor: 'aws', hint: '通过 PostgreSQL 协议接入' },
  { key: 'redshift', name: 'Amazon Redshift', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'Rs', color: '#8c4fff', defaultPort: 5439, category: 'analytics', vendor: 'aws', hint: '通过 PostgreSQL 协议接入；部分 DDL 语法差异' },
  { key: 'cockroachdb', name: 'CockroachDB', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'Cr', color: '#6933ff', defaultPort: 26257, category: 'sql', hint: '通过 PostgreSQL 协议接入' },
  { key: 'yugabyte', name: 'YugabyteDB', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'Yb', color: '#322965', defaultPort: 5433, category: 'sql', hint: '通过 PostgreSQL 协议接入' },
  { key: 'greenplum', name: 'Greenplum', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'Gp', color: '#73c354', defaultPort: 5432, category: 'analytics', hint: '通过 PostgreSQL 协议接入' },
  { key: 'timescaledb', name: 'TimescaleDB', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'Tm', color: '#fdb515', defaultPort: 5432, category: 'analytics', hint: '通过 PostgreSQL 协议接入' },
  // —— SQL Server wire —— //
  { key: 'azure_sql', name: 'Azure SQL Database', support: 'basic', runtimeType: 'SQL Server', monogram: 'Az', color: '#0078d4', defaultPort: 1433, category: 'cloud', vendor: 'azure', hint: '通过 SQL Server 协议接入' },
  { key: 'azure_synapse', name: 'Azure Synapse Analytics', support: 'basic', runtimeType: 'SQL Server', monogram: 'Sy', color: '#0078d4', defaultPort: 1433, category: 'analytics', vendor: 'azure', hint: '通过 SQL Server 协议接入' },
  { key: 'mssql_localdb', name: 'Microsoft SQL Server LocalDB', support: 'basic', runtimeType: 'SQL Server', monogram: 'LDB', color: '#cc2927', defaultPort: 0, category: 'embedded', hint: '需 Windows + 命名管道，连接串自行填写' },
  // —— MongoDB wire —— //
  { key: 'documentdb', name: 'Amazon DocumentDB', support: 'basic', runtimeType: 'MongoDB', monogram: 'Dd', color: '#ff9900', defaultPort: 27017, category: 'cloud', vendor: 'aws', hint: '通过 MongoDB 协议接入' },
  { key: 'cosmosdb_mongo', name: 'Azure Cosmos DB (MongoDB API)', support: 'basic', runtimeType: 'MongoDB', monogram: 'Cm', color: '#0078d4', defaultPort: 10255, category: 'cloud', vendor: 'azure', hint: '通过 MongoDB 协议接入' },
  // —— Redis wire —— //
  { key: 'keydb', name: 'KeyDB', support: 'basic', runtimeType: 'Redis', monogram: 'Kd', color: '#a82e21', defaultPort: 6379, category: 'cache', hint: '完全兼容 Redis 协议' },
  { key: 'dragonfly', name: 'Dragonfly', support: 'basic', runtimeType: 'Redis', monogram: 'Df', color: '#27aae1', defaultPort: 6379, category: 'cache', hint: '兼容 Redis 协议' },
  { key: 'elasticache_redis', name: 'Amazon ElastiCache (Redis)', support: 'basic', runtimeType: 'Redis', monogram: 'Er', color: '#ff9900', defaultPort: 6379, category: 'cloud', vendor: 'aws', hint: '兼容 Redis 协议' },
  // —— ClickHouse wire（其实就是 ClickHouse 自身） —— //
  { key: 'chproxy', name: 'ClickHouse Cluster (Proxy)', support: 'basic', runtimeType: 'ClickHouse', monogram: 'Cx', color: '#ffcc00', defaultPort: 8123, category: 'analytics', hint: '通过 ClickHouse HTTP 协议接入' },
  // —— Cassandra wire —— //
  { key: 'scylla', name: 'ScyllaDB', support: 'basic', runtimeType: 'Cassandra', monogram: 'Sc', color: '#5fa8d3', defaultPort: 9042, category: 'nosql', hint: '完全兼容 Cassandra CQL 协议' },
  { key: 'astra_db', name: 'DataStax Astra DB', support: 'basic', runtimeType: 'Cassandra', monogram: 'As', color: '#3b1e54', defaultPort: 29042, category: 'cloud', hint: '通过 Cassandra CQL 协议接入（需 Secure Connect Bundle）' },
  // —— Elasticsearch wire —— //
  { key: 'opensearch', name: 'OpenSearch', support: 'basic', runtimeType: 'Elasticsearch', monogram: 'Os', color: '#005EB8', defaultPort: 9200, category: 'nosql', hint: '通过 Elasticsearch 兼容 REST API 接入' },
  { key: 'aliyun_es', name: '阿里云 Elasticsearch', support: 'basic', runtimeType: 'Elasticsearch', monogram: 'Ae', color: '#ff6a00', defaultPort: 9200, category: 'cloud', vendor: 'aliyun', hint: '通过 Elasticsearch REST API 接入' },

  // ===========================================================================
  // 阿里云数据库（Alibaba Cloud）
  // ===========================================================================
  // 这里覆盖了阿里云常见的 RDS / PolarDB / DRDS / ADB 全家桶。
  // 全部通过协议兼容路径接入主进程驱动；UI 上能完整执行：
  //   编辑 / 查阅 / 增删改查 / 索引 / 外键（如适用）/ 视图 / 函数 / 过程 /
  //   触发器 / 分区 / 序列（MariaDB 路径）/ 用户管理 / 备份 dump / 数据导出 /
  //   服务端监控 / 会话管理 / 全库搜索。
  //
  // 端口默认值取阿里云控制台「内网/外网连接地址」最常出现的端口；
  // 用户在新建连接时可以改写。SSL 推荐打开（阿里云大部分实例默认启用）。
  { key: 'aliyun_rds_mysql', name: '阿里云 RDS for MySQL', support: 'basic', runtimeType: 'MySQL', monogram: '阿M', color: '#ff6a00', defaultPort: 3306, category: 'cloud', vendor: 'aliyun', hint: '阿里云 RDS MySQL，通过 MySQL 协议接入；需在白名单放行客户端 IP，建议开启 SSL' },
  { key: 'aliyun_rds_mariadb', name: '阿里云 RDS for MariaDB', support: 'basic', runtimeType: 'MariaDB', monogram: '阿Ma', color: '#ff6a00', defaultPort: 3306, category: 'cloud', vendor: 'aliyun', hint: '阿里云 RDS MariaDB（10.3/10.5），通过 MariaDB 协议接入' },
  { key: 'aliyun_rds_pg', name: '阿里云 RDS for PostgreSQL', support: 'basic', runtimeType: 'PostgreSQL', monogram: '阿P', color: '#ff6a00', defaultPort: 5432, category: 'cloud', vendor: 'aliyun', hint: '阿里云 RDS PostgreSQL，通过 PG 协议接入；建议开启 SSL' },
  { key: 'aliyun_rds_mssql', name: '阿里云 RDS for SQL Server', support: 'basic', runtimeType: 'SQL Server', monogram: '阿S', color: '#ff6a00', defaultPort: 1433, category: 'cloud', vendor: 'aliyun', hint: '阿里云 RDS SQL Server，通过 TDS 协议接入；多版本支持' },
  { key: 'aliyun_polardb_mysql', name: 'PolarDB for MySQL', support: 'basic', runtimeType: 'MySQL', monogram: 'Pl', color: '#ff6a00', defaultPort: 3306, category: 'cloud', vendor: 'aliyun', hint: 'PolarDB 集群版，MySQL 协议；推荐使用集群读写分离地址' },
  { key: 'aliyun_polardb_pg', name: 'PolarDB for PostgreSQL', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'PP', color: '#ff6a00', defaultPort: 5432, category: 'cloud', vendor: 'aliyun', hint: 'PolarDB PG 兼容版，PostgreSQL 协议' },
  { key: 'aliyun_polardb_oracle', name: 'PolarDB for Oracle 兼容版', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'PO', color: '#ff6a00', defaultPort: 1521, category: 'cloud', vendor: 'aliyun', hint: 'PolarDB Oracle 兼容版底层是 PG，连接走 PG 协议；Oracle 风格语法部分通过兼容层' },
  { key: 'aliyun_polardb_x', name: 'PolarDB-X (DRDS)', support: 'basic', runtimeType: 'MySQL', monogram: 'PX', color: '#ff6a00', defaultPort: 3306, category: 'cloud', vendor: 'aliyun', hint: 'PolarDB-X / 原 DRDS，分布式 MySQL；通过 MySQL 协议接入；DDL 写法部分受限' },
  { key: 'aliyun_oceanbase', name: '阿里云 OceanBase', support: 'basic', runtimeType: 'MySQL', monogram: 'OB', color: '#ff6a00', defaultPort: 2883, category: 'cloud', vendor: 'aliyun', hint: '阿里云 OceanBase 云版本（默认 MySQL 模式）；Oracle 模式需另行配置' },
  { key: 'aliyun_adb_mysql', name: 'AnalyticDB for MySQL (ADB)', support: 'basic', runtimeType: 'MySQL', monogram: 'AD', color: '#ff6a00', defaultPort: 3306, category: 'analytics', vendor: 'aliyun', hint: '阿里云分析型数据库 MySQL 版，通过 MySQL 协议接入；面向分析场景' },
  { key: 'aliyun_adb_pg', name: 'AnalyticDB for PostgreSQL', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'AP', color: '#ff6a00', defaultPort: 5432, category: 'analytics', vendor: 'aliyun', hint: '阿里云分析型数据库 PG 版（基于 Greenplum），PG 协议接入' },
  { key: 'aliyun_mongodb', name: '阿里云 MongoDB', support: 'basic', runtimeType: 'MongoDB', monogram: 'AM', color: '#ff6a00', defaultPort: 3717, category: 'cloud', vendor: 'aliyun', hint: '阿里云 MongoDB（单节点 / 副本集 / 分片），通过 mongo 协议接入；端口默认 3717' },
  { key: 'aliyun_redis', name: '阿里云 Redis', support: 'basic', runtimeType: 'Redis', monogram: 'AR', color: '#ff6a00', defaultPort: 6379, category: 'cloud', vendor: 'aliyun', hint: '阿里云 Redis 标准版 / 集群版，Redis 协议；集群版用户名通常为空，密码即 Token' },
  { key: 'aliyun_tair', name: 'Tair (阿里云 Redis 企业版)', support: 'basic', runtimeType: 'Redis', monogram: 'Ta', color: '#ff6a00', defaultPort: 6379, category: 'cloud', vendor: 'aliyun', hint: 'Tair 完全兼容 Redis 协议；扩展模块（如 TairString / TairZset）部分命令为 Tair 私有' },
  { key: 'aliyun_clickhouse', name: '阿里云 ClickHouse', support: 'basic', runtimeType: 'ClickHouse', monogram: 'AC', color: '#ff6a00', defaultPort: 8123, category: 'cloud', vendor: 'aliyun', hint: '阿里云 ClickHouse 云版本，HTTP / HTTPS 协议；建议配置完整 endpoint' },
  { key: 'aliyun_selectdb', name: 'SelectDB Cloud (阿里云)', support: 'basic', runtimeType: 'MySQL', monogram: 'Sd', color: '#ff6a00', defaultPort: 9030, category: 'cloud', vendor: 'aliyun', hint: '基于 Apache Doris 的云数仓，通过 MySQL 协议接入' },

  // ===========================================================================
  // 腾讯云数据库（Tencent Cloud）
  // ===========================================================================
  // 覆盖腾讯云 CDB / TDSQL / CynosDB（TencentDB-X / Tencent CloudBase）家族。
  // 同样全部通过协议兼容路径接入；CRUD / 编辑 / 导出与其他数据库一致。
  { key: 'tencent_cdb_mysql', name: '腾讯云 CDB for MySQL', support: 'basic', runtimeType: 'MySQL', monogram: '腾M', color: '#00a4ff', defaultPort: 3306, category: 'cloud', vendor: 'tencent', hint: '腾讯云 CDB MySQL（云数据库 MySQL），通过 MySQL 协议接入；需放行客户端 IP' },
  { key: 'tencent_cdb_mariadb', name: '腾讯云 CDB for MariaDB', support: 'basic', runtimeType: 'MariaDB', monogram: '腾Ma', color: '#00a4ff', defaultPort: 3306, category: 'cloud', vendor: 'tencent', hint: '腾讯云 MariaDB（金融级），通过 MariaDB 协议接入' },
  { key: 'tencent_cdb_pg', name: '腾讯云 CDB for PostgreSQL', support: 'basic', runtimeType: 'PostgreSQL', monogram: '腾P', color: '#00a4ff', defaultPort: 5432, category: 'cloud', vendor: 'tencent', hint: '腾讯云 PostgreSQL，通过 PG 协议接入' },
  { key: 'tencent_cdb_mssql', name: '腾讯云 CDB for SQL Server', support: 'basic', runtimeType: 'SQL Server', monogram: '腾S', color: '#00a4ff', defaultPort: 1433, category: 'cloud', vendor: 'tencent', hint: '腾讯云 SQL Server 云版本，通过 TDS 协议接入' },
  { key: 'tencent_tdsql_mysql', name: 'TDSQL-C MySQL', support: 'basic', runtimeType: 'MySQL', monogram: 'TC', color: '#00a4ff', defaultPort: 3306, category: 'cloud', vendor: 'tencent', hint: 'TDSQL-C（原 CynosDB）MySQL 版，云原生分布式；通过 MySQL 协议接入' },
  { key: 'tencent_tdsql_pg', name: 'TDSQL-C PostgreSQL', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'TP', color: '#00a4ff', defaultPort: 5432, category: 'cloud', vendor: 'tencent', hint: 'TDSQL-C PostgreSQL 版，云原生分布式；通过 PG 协议接入' },
  { key: 'tencent_tdsql_mysql_share', name: 'TDSQL MySQL 分布式版（分片）', support: 'basic', runtimeType: 'MySQL', monogram: 'TS', color: '#00a4ff', defaultPort: 3306, category: 'cloud', vendor: 'tencent', hint: 'TDSQL MySQL 金融级分布式（原 TDSQL Sharding），通过 MySQL 协议接入；DDL 部分语法受限' },
  { key: 'tencent_tdsql_postgres_xz', name: 'TDSQL PostgreSQL 版（分布式）', support: 'basic', runtimeType: 'PostgreSQL', monogram: 'TG', color: '#00a4ff', defaultPort: 5432, category: 'cloud', vendor: 'tencent', hint: 'TDSQL PostgreSQL 金融级分布式（原 TBase），PG 协议接入' },
  { key: 'tencent_oracle', name: '腾讯云 RDS for Oracle (CDB Oracle)', support: 'unsupported', runtimeType: null, monogram: '腾O', color: '#00a4ff', defaultPort: 1521, category: 'cloud', vendor: 'tencent', hint: '腾讯云 Oracle 实例已下线 / 不再新接入；旧用户可用 Oracle 卡片以 Oracle 协议直连' },
  { key: 'tencent_mongodb', name: '腾讯云 MongoDB', support: 'basic', runtimeType: 'MongoDB', monogram: 'TM', color: '#00a4ff', defaultPort: 27017, category: 'cloud', vendor: 'tencent', hint: '腾讯云 MongoDB（副本集 / 分片），通过 mongo 协议接入' },
  { key: 'tencent_redis', name: '腾讯云 Redis', support: 'basic', runtimeType: 'Redis', monogram: 'TR', color: '#00a4ff', defaultPort: 6379, category: 'cloud', vendor: 'tencent', hint: '腾讯云 Redis 标准版 / 集群版，Redis 协议；用户名为空、密码即实例密码' },
  { key: 'tencent_keewidb', name: '腾讯云 KeeWiDB', support: 'basic', runtimeType: 'Redis', monogram: 'KW', color: '#00a4ff', defaultPort: 6379, category: 'cloud', vendor: 'tencent', hint: 'KeeWiDB 完全兼容 Redis 协议；持久化型 KV，命令集与 Redis 7 兼容' },
  { key: 'tencent_clickhouse', name: '腾讯云 ClickHouse', support: 'basic', runtimeType: 'ClickHouse', monogram: 'TC2', color: '#00a4ff', defaultPort: 8123, category: 'cloud', vendor: 'tencent', hint: '腾讯云 ClickHouse 云版本，HTTP/HTTPS 协议' },
  { key: 'tencent_es', name: '腾讯云 Elasticsearch', support: 'basic', runtimeType: 'Elasticsearch', monogram: 'TE', color: '#00a4ff', defaultPort: 9200, category: 'cloud', vendor: 'tencent', hint: '腾讯云 ES，通过 ES REST API 接入；支持 X-Pack 安全' },
  { key: 'tencent_doris', name: '腾讯云 Doris (TencentDB for Doris)', support: 'basic', runtimeType: 'MySQL', monogram: 'TD', color: '#00a4ff', defaultPort: 9030, category: 'analytics', vendor: 'tencent', hint: 'TencentDB for Doris，通过 MySQL 协议接入；OLAP 分析' },
  { key: 'tencent_tcaplus', name: '腾讯云 TcaplusDB', support: 'unsupported', runtimeType: null, monogram: 'Tp', color: '#00a4ff', defaultPort: 0, category: 'cloud', vendor: 'tencent', hint: '腾讯自研游戏 NoSQL 数据库，需 SDK 接入；尚未集成驱动' },

  // ===========================================================================
  // 暂不支持：尚未集成对应驱动，仅作为列表展示，不可选
  // ===========================================================================
  // 这些数据库需要专属 SDK 或鉴权流程（云身份、HTTP token、特殊协议），
  // 后续版本可按需补充原生驱动。
  { key: 'dynamodb', name: 'Amazon DynamoDB', support: 'unsupported', runtimeType: null, monogram: 'Dn', color: '#4053d6', defaultPort: 0, category: 'cloud' },
  { key: 'bigquery', name: 'Google BigQuery', support: 'unsupported', runtimeType: null, monogram: 'Bq', color: '#4285f4', defaultPort: 0, category: 'analytics' },
  { key: 'spanner', name: 'Google Cloud Spanner', support: 'unsupported', runtimeType: null, monogram: 'GS', color: '#4285f4', defaultPort: 0, category: 'cloud' },
  { key: 'databricks', name: 'Databricks', support: 'unsupported', runtimeType: null, monogram: 'Db', color: '#ff3621', defaultPort: 443, category: 'analytics' },
  { key: 'derby', name: 'Apache Derby', support: 'unsupported', runtimeType: null, monogram: 'De', color: '#d22128', defaultPort: 1527, category: 'sql' },
  { key: 'hive', name: 'Apache Hive', support: 'unsupported', runtimeType: null, monogram: 'Hv', color: '#fdee21', defaultPort: 10000, category: 'analytics' },
  { key: 'couchbase', name: 'Couchbase Server', support: 'unsupported', runtimeType: null, monogram: 'Cb', color: '#ea2328', defaultPort: 8091, category: 'nosql' },
  { key: 'exasol', name: 'Exasol', support: 'unsupported', runtimeType: null, monogram: 'Ex', color: '#0a4a89', defaultPort: 8563, category: 'analytics' },
  { key: 'h2', name: 'H2', support: 'unsupported', runtimeType: null, monogram: 'H2', color: '#1a4380', defaultPort: 9092, category: 'embedded' },
  { key: 'hsqldb', name: 'HSQLDB', support: 'unsupported', runtimeType: null, monogram: 'Hs', color: '#3a9c5e', defaultPort: 9001, category: 'embedded' },
  { key: 'db2', name: 'IBM Db2 LUW', support: 'unsupported', runtimeType: null, monogram: 'D2', color: '#1f70c1', defaultPort: 50000, category: 'sql' },
  { key: 'sybase', name: 'Sybase ASE', support: 'unsupported', runtimeType: null, monogram: 'Sb', color: '#9b6cd6', defaultPort: 5000, category: 'sql' },
  { key: 'vertica', name: 'Vertica', support: 'unsupported', runtimeType: null, monogram: 'Vt', color: '#0095d4', defaultPort: 5433, category: 'analytics' },
  { key: 'athena', name: 'Amazon Athena', support: 'unsupported', runtimeType: null, monogram: 'At', color: '#ff9900', defaultPort: 0, category: 'cloud' },
  { key: 'ignite', name: 'Apache Ignite', support: 'unsupported', runtimeType: null, monogram: 'Ig', color: '#ed1c24', defaultPort: 10800, category: 'sql' },
  { key: 'phoenix', name: 'Apache Phoenix', support: 'unsupported', runtimeType: null, monogram: 'Ph', color: '#cf6700', defaultPort: 8765, category: 'sql' },
  { key: 'spark', name: 'Apache Spark', support: 'unsupported', runtimeType: null, monogram: 'Sp', color: '#e25a1c', defaultPort: 10000, category: 'analytics' },
  { key: 'denodo', name: 'Denodo', support: 'unsupported', runtimeType: null, monogram: 'Dn', color: '#003a70', defaultPort: 9999, category: 'sql' },
  { key: 'duckdb', name: 'DuckDB', support: 'unsupported', runtimeType: null, monogram: 'Du', color: '#fff200', defaultPort: 0, category: 'embedded' },
  { key: 'firebird', name: 'Firebird', support: 'unsupported', runtimeType: null, monogram: 'Fb', color: '#fa5b00', defaultPort: 3050, category: 'sql' },
  { key: 'informix', name: 'IBM Informix', support: 'unsupported', runtimeType: null, monogram: 'Ix', color: '#1f70c1', defaultPort: 9088, category: 'sql' },
  { key: 'influxdb', name: 'InfluxDB', support: 'unsupported', runtimeType: null, monogram: 'In', color: '#22adf6', defaultPort: 8086, category: 'analytics' },
  { key: 'iris', name: 'InterSystems IRIS', support: 'unsupported', runtimeType: null, monogram: 'Ir', color: '#333393', defaultPort: 1972, category: 'sql' },
  { key: 'mimer', name: 'Mimer SQL', support: 'unsupported', runtimeType: null, monogram: 'Mi', color: '#0099cc', defaultPort: 1360, category: 'sql' },
  { key: 'openedge', name: 'OpenEdge', support: 'unsupported', runtimeType: null, monogram: 'Oe', color: '#5b9c25', defaultPort: 0, category: 'sql' },
  { key: 'presto', name: 'Presto', support: 'unsupported', runtimeType: null, monogram: 'Ps', color: '#5890ff', defaultPort: 8080, category: 'analytics' },
  { key: 'hana', name: 'SAP HANA', support: 'unsupported', runtimeType: null, monogram: 'Hn', color: '#0a6ed1', defaultPort: 39015, category: 'sql' },
  { key: 'tarantool', name: 'Tarantool', support: 'unsupported', runtimeType: null, monogram: 'Tt', color: '#41b8e6', defaultPort: 3301, category: 'cache' },
  { key: 'teradata', name: 'Teradata Vantage', support: 'unsupported', runtimeType: null, monogram: 'Td', color: '#f37440', defaultPort: 1025, category: 'analytics' },
  { key: 'tibero', name: 'TmaxTibero', support: 'unsupported', runtimeType: null, monogram: 'Tb', color: '#003c75', defaultPort: 8629, category: 'sql' },
  { key: 'trino', name: 'Trino', support: 'unsupported', runtimeType: null, monogram: 'Tr', color: '#dd00a1', defaultPort: 8080, category: 'analytics' }
];

export function dbTypesBySupport(level: SupportLevel) {
  return DB_TYPES.filter((d) => d.support === level);
}
export function findDbType(key: string) {
  return DB_TYPES.find((d) => d.key === key);
}

/** 按云厂商筛选；vendor=null 时返回非云厂商条目 */
export function dbTypesByVendor(vendor: CloudVendor) {
  return DB_TYPES.filter((d) => (d.vendor ?? null) === vendor);
}

/** 该数据库类型是否属于指定云厂商 */
export function isFromVendor(t: DbTypeInfo | undefined, vendor: CloudVendor): boolean {
  return !!t && (t.vendor ?? null) === vendor;
}

/** 已被使用的云厂商集合（用于 UI 动态生成筛选标签） */
export function activeVendors(): CloudVendor[] {
  const set = new Set<CloudVendor>();
  for (const t of DB_TYPES) {
    if (t.vendor) set.add(t.vendor);
  }
  return Array.from(set);
}

/** 该类型是否能被新建连接（即拥有 runtimeType）。 */
export function isPickable(t: DbTypeInfo | undefined): boolean {
  return !!t && t.runtimeType != null;
}

/**
 * 主进程实际接受的 runtime 类型集合。
 * 该常量是 dbTypes.ts 与 dbManager.ts 之间的契约，
 * 任何 'complete' / 'basic' 卡片的 runtimeType 必须在此列表内，
 * 否则新建连接会在主进程被拒绝。
 */
export const ALLOWED_RUNTIME_TYPES: readonly RuntimeType[] = [
  'MySQL', 'MariaDB', 'PostgreSQL', 'SQLite', 'SQL Server',
  'Oracle', 'MongoDB', 'Redis', 'ClickHouse', 'Cassandra',
  'Elasticsearch', 'Snowflake'
] as const;

export function isAllowedRuntimeType(s: string | null | undefined): s is RuntimeType {
  return typeof s === 'string' && (ALLOWED_RUNTIME_TYPES as readonly string[]).includes(s);
}

/**
 * 把"任意"用户/历史填写过的类型字符串规范化为合法 RuntimeType。
 * 用于：旧版本写入的 connections.json 里可能存了"Microsoft SQL Server"等非法值。
 * 返回 null 表示不可识别（调用方应丢弃该连接，而不是回退成 MySQL）。
 */
export function normalizeRuntimeType(input: string | null | undefined): RuntimeType | null {
  if (!input) return null;
  if (isAllowedRuntimeType(input)) return input;
  const lower = String(input).toLowerCase();
  // 常见别名
  if (lower === 'mariadb') return 'MariaDB';
  if (lower === 'mysql') return 'MySQL';
  if (lower === 'postgres' || lower === 'pg' || lower === 'postgresql') return 'PostgreSQL';
  if (lower === 'sqlite' || lower === 'sqlite3') return 'SQLite';
  if (lower === 'mssql' || lower === 'microsoft sql server' || lower === 'sqlserver' || lower === 'sql server') return 'SQL Server';
  if (lower === 'oracle' || lower === 'orcl') return 'Oracle';
  if (lower === 'mongo' || lower === 'mongodb') return 'MongoDB';
  if (lower === 'redis') return 'Redis';
  if (lower === 'clickhouse' || lower === 'ch') return 'ClickHouse';
  if (lower === 'cassandra' || lower === 'scylla' || lower === 'scylladb') return 'Cassandra';
  if (lower === 'elasticsearch' || lower === 'es' || lower === 'opensearch') return 'Elasticsearch';
  if (lower === 'snowflake' || lower === 'sf') return 'Snowflake';
  return null;
}
