# Navicat Premium 16 — UI 仿真版

仿照 Navicat Premium 16 的全部功能布局做的桌面应用骨架。**只有 UI 与假数据**，不连接真实数据库。

## 技术栈

- Electron 31 (桌面外壳)
- Vite 5 + React 18 + TypeScript 5
- Ant Design 5 (UI 库)
- Zustand (轻量状态管理)
- Monaco Editor (SQL 编辑器)

## 功能覆盖

- 顶部菜单栏：文件 / 编辑 / 查看 / 收藏夹 / 工具 / 窗口 / 帮助
- 主工具栏：连接、表、视图、函数、事件、查询、报表、备份、自动运行、模型、图表、BI、数据传输、数据/结构同步、导入、导出、用户、监控、选项
- 左侧栏：连接树（多种数据库类型）+ 搜索
- 中央工作区（多标签）：
  - 欢迎页
  - 对象列表（表 / 视图 / 函数 / 查询 / 备份 / 计划）
  - 数据网格（含分页、表单视图、事务工具栏）
  - SQL 编辑器（Monaco + 结果集 / 剖析 / 状态 / 信息 / 历史）
  - 表设计器（字段 / 索引 / 外键 / 唯一 / 检查 / 触发器 / 选项 / 注释 / SQL 预览）
  - 视图设计器、函数 / 过程设计器
  - ER 图、模型工作区
  - 报表设计器（A4 画布 + 组件 + 属性）
  - 图表 / BI 仪表板
- 右侧 Inspector：一般 / 项目 / DDL
- 底部状态栏
- 对话框：新建连接（含 SSL/SSH/HTTP）、数据传输、结构同步、数据同步、导入向导、导出向导、备份、选项、关于

## 启动

```bash
cd d:\backendCode\Navicat
npm install
npm run dev
```

`npm run dev` 会同时启动 Vite 开发服务器和 Electron。

## 打包构建

```bash
npm run build
npm start
```

## 目录

```
electron/         Electron 主进程 + preload
src/
  components/     布局组件（菜单 / 工具栏 / 侧栏 / 工作区 / 状态栏 / 对话框）
    panes/        各类工作面板
    dialogs/      各种功能对话框
  data/           Mock 数据
  store/          Zustand 状态
  styles/         全局样式
```
