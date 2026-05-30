export type ThemeMode = 'light' | 'dark';

export interface ThemeTokens {
  // 背景
  bgChrome: string;
  bgPanel: string;
  bgWorkspace: string;
  bgSurface: string;
  bgHover: string;
  bgActive: string;
  bgSelected: string;
  bgStrip: string;

  // 边框
  borderStrong: string;
  borderRegular: string;
  borderSubtle: string;

  // 文本
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textInverse: string;

  // 主色
  brand: string;
  brandHover: string;
  brandSoft: string;
  success: string;
  warning: string;
  danger: string;
  info: string;

  // 对象图标色
  tableIcon: string;
  viewIcon: string;
  funcIcon: string;
  queryIcon: string;
}

export const lightTokens: ThemeTokens = {
  bgChrome: '#ebecee',
  bgPanel: '#f4f5f7',
  bgWorkspace: '#ffffff',
  bgSurface: '#ffffff',
  bgHover: '#e6ecf3',
  bgActive: '#d8e3f1',
  bgSelected: '#cee0f7',
  bgStrip: '#f1f2f4',

  borderStrong: '#bcc1c8',
  borderRegular: '#dcdfe3',
  borderSubtle: '#e7e9ec',

  textPrimary: '#2c2e31',
  textSecondary: '#5a606b',
  textMuted: '#8a909b',
  textInverse: '#ffffff',

  brand: '#3782c8',
  brandHover: '#2c6aaa',
  brandSoft: '#dde9f6',
  success: '#3aa55a',
  warning: '#d18616',
  danger: '#cf222e',
  info: '#3782c8',

  tableIcon: '#5a8dc4',
  viewIcon: '#9b6cd6',
  funcIcon: '#e5a14d',
  queryIcon: '#3aa5b3'
};

export const darkTokens: ThemeTokens = {
  bgChrome: '#2a2d33',
  bgPanel: '#22252a',
  bgWorkspace: '#2d3037',
  bgSurface: '#33363d',
  bgHover: '#383c44',
  bgActive: '#42485a',
  bgSelected: '#324a6e',
  bgStrip: '#1f2228',

  borderStrong: '#454b54',
  borderRegular: '#393d44',
  borderSubtle: '#2c3037',

  textPrimary: '#e6e9ef',
  textSecondary: '#b0b6c0',
  textMuted: '#7c8694',
  textInverse: '#1f2328',

  brand: '#5a9eea',
  brandHover: '#7ab2ee',
  brandSoft: '#2e4566',
  success: '#4ec06b',
  warning: '#e3a343',
  danger: '#f08591',
  info: '#5a9eea',

  tableIcon: '#7eaee6',
  viewIcon: '#b48aff',
  funcIcon: '#f5b85a',
  queryIcon: '#5cc7d4'
};

export function applyTokens(mode: ThemeMode) {
  const t = mode === 'dark' ? darkTokens : lightTokens;
  const root = document.documentElement;
  Object.entries(t).forEach(([k, v]) => {
    root.style.setProperty(`--nv-${kebab(k)}`, v as string);
  });
  root.dataset.theme = mode;
}

function kebab(s: string) {
  return s.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
}
