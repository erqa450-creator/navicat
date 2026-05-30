import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import path from 'node:path';
// 主进程 external：所有原生数据库驱动 + Node 内置模块
var nodeExternals = [
    'electron',
    // 数据库驱动
    'mysql2', 'mysql2/promise',
    'pg', 'pg-native',
    'better-sqlite3',
    'mssql', 'tedious',
    'mongodb', 'bson',
    'ioredis',
    'oracledb',
    '@clickhouse/client',
    '@elastic/elasticsearch',
    'cassandra-driver',
    'snowflake-sdk',
    'sql.js',
    'ssh2',
    // Node 内置
    'fs', 'fs/promises', 'path', 'net', 'tls', 'crypto', 'os', 'stream',
    'util', 'events', 'buffer', 'string_decoder', 'zlib', 'dns', 'http', 'https',
    'url', 'querystring', 'child_process', 'cluster'
];
export default defineConfig({
    plugins: [
        react(),
        electron([
            {
                entry: 'electron/main.ts',
                vite: {
                    build: {
                        outDir: 'dist-electron',
                        rollupOptions: { external: nodeExternals }
                    }
                }
            },
            {
                entry: 'electron/preload.ts',
                vite: {
                    build: {
                        outDir: 'dist-electron',
                        rollupOptions: { external: ['electron'] }
                    }
                }
            }
        ]),
        renderer()
    ],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, 'src')
        }
    },
    server: {
        port: 5173
    }
});
