import { useState, useEffect, useRef } from 'react';
import { X, Upload, Folder, File, Download, ArrowUp, RefreshCw, LoaderCircle } from 'lucide-react';
import { Icon } from './common';
import { bytes, join, errorText, request } from './model';
type Listing = {
  path: string;
  truncated: boolean;
  files: { kind: string; name: string; size: number; modified: number }[];
};
export function Files({ sid, target, close }: { sid: string; target: string; close: () => void }) {
  const [list, display] = useState<Listing>(),
    [busy, setBusy] = useState(false),
    [msg, note] = useState('');
  const input = useRef<HTMLInputElement>(null),
    active = useRef(true),
    pending = useRef(false);
  const path = list?.path || '.';
  const call = (action: string, p: string, file?: File) =>
    request(action, file || {}, {
      'X-GhostTerm-Session': sid,
      'X-GhostTerm-Path': encodeURIComponent(p),
      'X-GhostTerm-Size': String(file?.size ?? 0),
    });
  async function run(fn: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    note('');
    try {
      await fn();
    } catch (e) {
      note(errorText(e));
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }
  async function load(p: string) {
    const next: Listing = await (await call('ls', p)).json();
    next.files.sort(
      (a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name),
    );
    display(next);
  }
  useEffect(() => {
    active.current = true;
    run(() => load('.'));
    return () => {
      active.current = false;
    };
  }, []);
  const go = (p: string) => run(() => load(p));
  async function download(name: string) {
    const r = await call('download', join(path, name));
    const b = await r.blob();
    if (!active.current) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function upload(file: File) {
    if (file.size > 128 * 1024 * 1024) throw Error('文件超过 128 MiB');
    await call('upload', join(path, file.name), file);
    await load(path);
    note('上传成功');
  }
  return (
    <aside className="files">
      <div className="heading">
        <strong>SFTP 文件</strong>
        <Icon label="关闭文件" disabled={busy} action={close}>
          <X />
        </Icon>
      </div>
      <small className="mono wrap">{target}</small>
      <div className="file-tools">
        <Icon
          label="上级目录"
          action={() => go(path.slice(0, path.lastIndexOf('/')) || '/')}
          disabled={busy || !list || path === '/'}
        >
          <ArrowUp />
        </Icon>
        <Icon label="刷新目录" action={() => go(path)} disabled={busy}>
          <RefreshCw />
        </Icon>
        <button
          className="secondary"
          onClick={() => input.current?.click()}
          disabled={busy || !list}
        >
          <Upload />
          上传
        </button>
        <input
          hidden
          aria-label="选择上传文件"
          type="file"
          ref={input}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) run(() => upload(file));
          }}
        />
      </div>
      <code className="file-path wrap">{path}</code>
      {busy && (
        <div className="hint">
          <LoaderCircle className="spin" />
          正在传输
        </div>
      )}
      {msg && (
        <p role="status" className="wrap">
          {msg}
        </p>
      )}
      <div className="file-list">
        {list?.files.map((f) => (
          <button
            className="file"
            key={f.name}
            disabled={busy || f.kind === 'other'}
            title={f.kind === 'dir' ? '打开 ' + f.name : '下载 ' + f.name}
            onClick={() =>
              f.kind === 'dir' ? go(join(path, f.name)) : run(() => download(f.name))
            }
          >
            {f.kind === 'dir' ? <Folder /> : <File />}
            <span>{f.name}</span>
            {f.kind === 'file' && (
              <>
                <small>{bytes(f.size)}</small>
                <Download />
              </>
            )}
          </button>
        ))}
        {list && !list.files.length && <p>空目录</p>}
        {list?.truncated && <p>仅列出前 3000 项</p>}
      </div>
      <small>单文件上限 128 MiB · 不覆盖同名文件</small>
    </aside>
  );
}
