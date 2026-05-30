import React from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App';
import { useSettings } from './store/settings';
import { lightTokens, darkTokens } from './theme/tokens';
import './styles/global.css';

const Root: React.FC = () => {
  const mode = useSettings((s) => s.theme);
  const t = mode === 'dark' ? darkTokens : lightTokens;
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: t.brand,
          colorBgContainer: t.bgSurface,
          colorBgElevated: t.bgSurface,
          colorBorder: t.borderRegular,
          colorBorderSecondary: t.borderSubtle,
          colorText: t.textPrimary,
          colorTextSecondary: t.textSecondary,
          colorTextTertiary: t.textMuted,
          borderRadius: 4,
          fontSize: 12,
          fontFamily: '"Segoe UI Variable","Segoe UI","Microsoft YaHei",system-ui,sans-serif'
        },
        components: {
          Menu: { itemHeight: 28, fontSize: 12 },
          Tabs: { cardBg: 'transparent', itemActiveColor: t.brand },
          Table: { headerBg: t.bgStrip, cellPaddingBlockSM: 4, headerSplitColor: t.borderRegular },
          Tree: { nodeSelectedBg: t.bgSelected, nodeHoverBg: t.bgHover, directoryNodeSelectedBg: t.bgSelected },
          Tooltip: { fontSize: 11 },
          Button: { defaultBg: t.bgSurface }
        }
      }}
    >
      <App />
    </ConfigProvider>
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
);
