import { useEffect } from 'react';
import { useWorkspace } from '../store/workspace';
import { useSettings } from '../store/settings';
import { useConnections } from '../store/connections';
import { message } from 'antd';
import type { DialogKey, DialogContext } from '../App';

/**
 * 全局快捷键。
 *
 * 实际生效：
 *   Ctrl+N            新建连接
 *   Ctrl+Q            新建查询
 *   Ctrl+W            关闭当前 Tab
 *   Ctrl+Tab          下一个 Tab
 *   Ctrl+Shift+Tab    上一个 Tab
 *   F5                刷新（当前 tab 关联的连接 / 数据库；data-grid 触发数据 reload 事件）
 *   Ctrl+R            同 F5（浏览器原始 Ctrl+R 也会触发，统一拦截）
 *   F6                打开命令行界面
 *   F10               切换导航窗格
 *   F11               留给系统全屏（不拦截）
 *   Ctrl+,            打开偏好设置
 *
 * 输入框 / 文本域内仍允许 Ctrl+Q / Ctrl+, 等"非破坏性"快捷键，
 * 但 Ctrl+W / Ctrl+N / F5 等会避开输入控件，避免误关 / 误触发。
 */

/** data-grid 自定义 reload 事件名；DataGridPane 内监听并重载 */
export const DATAGRID_REFRESH_EVENT = 'navicat:datagrid-refresh';

export function useGlobalShortcuts(openDialog: (k: DialogKey, ctx?: DialogContext) => void) {
  const { tabs, activeKey, setActive, closeTab, openTab } = useWorkspace();
  const { toggleSidebar } = useSettings();
  // 通过 getState 读 connections store，避免被 hook 重订阅引起重渲染
  const refreshConnection = useConnections((s) => s.refreshConnection);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.getAttribute('contenteditable') === 'true';
      const ctrl = e.ctrlKey || e.metaKey;

      // ===== Ctrl+, 打开偏好（即使在输入框里也支持） =====
      if (ctrl && e.key === ',') {
        e.preventDefault();
        openDialog('preferences');
        return;
      }

      if (ctrl && !isInput && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        openDialog('new-connection');
        return;
      }
      if (ctrl && (e.key === 'q' || e.key === 'Q')) {
        e.preventDefault();
        openTab({ key: `q-${Date.now()}`, title: '无标题 - 查询', kind: 'sql-editor' });
        return;
      }
      if (ctrl && !isInput && (e.key === 'w' || e.key === 'W')) {
        e.preventDefault();
        const cur = tabs.find((t) => t.key === activeKey);
        if (cur && cur.closable !== false) closeTab(activeKey);
        return;
      }
      if (ctrl && e.key === 'Tab') {
        e.preventDefault();
        const idx = tabs.findIndex((t) => t.key === activeKey);
        const next = e.shiftKey
          ? tabs[(idx - 1 + tabs.length) % tabs.length]
          : tabs[(idx + 1) % tabs.length];
        if (next) setActive(next.key);
        return;
      }

      // ===== F5 / Ctrl+R 刷新当前 tab 关联的连接 + 通知 data-grid =====
      if (e.key === 'F5' || (ctrl && (e.key === 'r' || e.key === 'R'))) {
        e.preventDefault();
        const cur = tabs.find((t) => t.key === activeKey);
        // 1) 关联到具体连接 → 刷新该连接元数据
        if (cur?.connection) {
          refreshConnection(cur.connection).catch((err: any) => {
            message.error(`刷新失败: ${err?.message ?? err}`);
          });
          message.success(`已刷新连接 ${cur.connection}`);
        } else {
          message.info('当前 Tab 未关联连接，无需刷新');
        }
        // 2) 让 data-grid / 类似 pane 自行 reload
        window.dispatchEvent(new CustomEvent(DATAGRID_REFRESH_EVENT, {
          detail: { tabKey: activeKey }
        }));
        return;
      }

      if (e.key === 'F6') {
        e.preventDefault();
        openTab({ key: 'cli', title: '命令列表界面', kind: 'cli' });
        return;
      }
      if (e.key === 'F10') {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      // F11 故意不拦截：Electron / 浏览器全屏由系统接管
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tabs, activeKey, setActive, closeTab, openTab, openDialog, toggleSidebar, refreshConnection]);
}
