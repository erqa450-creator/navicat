function fileApi() {
  const a = window.navicat?.file;
  if (!a) throw new Error('本地文件 IPC 未就绪。请在 Electron 内运行。');
  return a;
}

export function canUseNativeFileExport(): boolean {
  return !!window.navicat?.file;
}

export async function chooseExportDirectory(): Promise<string | null> {
  return fileApi().chooseExportDirectory();
}

export async function chooseOpenFile(options?: {
  title?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string | null> {
  return fileApi().chooseOpenFile(options);
}

export async function writeTextExportFile(
  directory: string,
  filename: string,
  text: string,
  withBom = false
): Promise<string> {
  const r = await fileApi().writeExportFile(directory, filename, withBom ? `\uFEFF${text}` : text);
  return r.path;
}

export async function writeBinaryExportFile(
  directory: string,
  filename: string,
  bytes: Uint8Array
): Promise<string> {
  const r = await fileApi().writeExportFile(directory, filename, bytes);
  return r.path;
}

export interface ExportTextWriter {
  path: string;
  size(): number;
  write(chunk: string): Promise<void>;
  close(): Promise<string>;
  abort(): Promise<void>;
}

export async function createExportTextWriter(
  directory: string,
  filename: string,
  withBom = false
): Promise<ExportTextWriter> {
  const api = fileApi();
  const started = await api.startExportFile(directory, filename);
  let closed = false;
  let bytes = 0;

  const write = async (chunk: string) => {
    if (closed) throw new Error('导出文件已关闭');
    bytes += chunk.length;
    await api.appendExportFile(started.id, chunk);
  };

  if (withBom) await write('\uFEFF');

  return {
    path: started.path,
    size: () => bytes,
    write,
    close: async () => {
      if (closed) return started.path;
      closed = true;
      const r = await api.finishExportFile(started.id);
      return r.path ?? started.path;
    },
    abort: async () => {
      if (closed) return;
      closed = true;
      await api.abortExportFile(started.id);
    }
  };
}
