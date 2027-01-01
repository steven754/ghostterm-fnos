import {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  type Ref,
  type FormEvent,
} from 'react';
import { Terminal, FitAddon, init, type ITheme } from 'ghostty-web';
import {
  ArrowRight,
  ShieldCheck,
  ShieldQuestion,
  RefreshCw,
  ChevronUp,
  ChevronDown,
  KeyRound,
  Monitor,
  LoaderCircle,
  AlertCircle,
  X,
  Plus,
  Search,
} from 'lucide-react';
import { Icon, HostFields, Secret } from './common';
import {
  type Info,
  type Status,
  type Host,
  type Profile,
  base,
  normalize,
  post,
  errorText,
} from './model';

let loaded: Promise<void> | undefined;
const colors: Record<Profile['theme'], ITheme> = {
  night: {
    background: '#10121b',
    foreground: '#e1e4f4',
    cursor: '#afa7ff',
    green: '#72e2bb',
    cyan: '#69dbef',
    blue: '#8dafff',
    yellow: '#f9cc80',
    red: '#ff818f',
    magenta: '#d3a0fe',
    selectionBackground: '#53458b',
  },
  ocean: {
    background: '#091c24',
    foreground: '#d5f2f1',
    cursor: '#4ee1cd',
    green: '#5ee8af',
    cyan: '#62d9fa',
    blue: '#91b9ff',
    red: '#ff8193',
    selectionBackground: '#166274',
  },
  dawn: {
    background: '#fafaff',
    foreground: '#252439',
    cursor: '#5639b8',
    green: '#147257',
    cyan: '#127183',
    blue: '#3059b2',
    red: '#b43246',
    yellow: '#865919',
    selectionBackground: '#dfdbff',
  },
};
type Verify = { address: string; algorithm: string; fingerprint: string };
export type Handle = { search: () => void; send: (text: string) => void; focus: () => void };
type Props = {
  seed: Host;
  active: boolean;
  settings: Profile;
  setInfo: (i: Info) => void;
  edit: (h: Host) => void;
  trusted: (a: string, f: string) => void;
  ref: Ref<Handle>;
  onFocus: () => void;
  split: boolean;
  close: () => void;
};
const encoder = new TextEncoder();
export function Pane({
  seed,
  active,
  settings,
  setInfo,
  edit,
  trusted,
  ref,
  onFocus,
  split,
  close,
}: Props) {
  const [h, setH] = useState(seed),
    [status, setStatus] = useState<Status>('idle'),
    [error, setError] = useState(''),
    [check, setCheck] = useState<Verify>();
  const [showSearch, show] = useState(false),
    [query, querySet] = useState(''),
    [counter, count] = useState(''),
    [ctrl, ctrlSet] = useState(false),
    [dims, size] = useState(''),
    [sid, session] = useState('');
  const el = useRef<HTMLDivElement>(null),
    sock = useRef<WebSocket | null>(null),
    term = useRef<Terminal | null>(null),
    fitter = useRef<FitAddon | null>(null);
  const onOutput = useRef<null | (() => void)>(null);
  const ctrlRef = useRef(false),
    attempt = useRef(0),
    match = useRef(-1),
    chosen = useRef<File | null>(null);
  const title = h.name || h.host || '新连接';
  const target = h.user + '@' + (h.host.includes(':') ? '[' + h.host + ']' : h.host) + ':' + h.port;
  useEffect(() => {
    setInfo({
      status,
      name: status === 'idle' ? '新连接' : title,
      target,
      session: sid,
      size: dims,
    });
  }, [status, title, target, sid, dims]);
  function write(data: string) {
    const ws = sock.current;
    if (!ws || ws.readyState !== 1) return;
    if (ctrlRef.current) {
      ctrlSet(false);
      ctrlRef.current = false;
      if (/^[a-zA-Z]$/.test(data))
        data = String.fromCharCode(data.toUpperCase().charCodeAt(0) - 64);
    }
    const bytes = encoder.encode(data);
    for (let i = 0; i < bytes.length; i += 32768) ws.send(bytes.subarray(i, i + 32768));
  }
  function paste(text: string) {
    const clean = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
    if (clean.length > 128 * 1024) {
      window.alert('文本过长，请改用文件上传');
      return;
    }
    if (/[\r\n]/.test(clean) && !window.confirm('粘贴的文本包含换行，可能执行多条命令。继续粘贴？'))
      return;
    term.current?.paste(clean);
    term.current?.focus();
  }
  useImperativeHandle(ref, () => ({
    search: () => show((v) => !v),
    send: paste,
    focus: () => status === 'ready' && term.current?.focus(),
  }));
  function reset() {
    attempt.current++;
    const ws = sock.current;
    sock.current = null;
    ws?.close();
    term.current?.dispose();
    term.current = null;
    fitter.current = null;
    el.current?.replaceChildren();
    chosen.current = null;
    ctrlRef.current = false;
  }
  function back() {
    reset();
    setStatus('idle');
    setError('');
    session('');
    size('');
    show(false);
    querySet('');
    ctrlSet(false);
    setCheck(undefined);
  }
  useEffect(() => () => reset(), []);
  useLayoutEffect(() => {
    const t = term.current;
    if (!t) return;
    t.options.theme = colors[settings.theme];
    t.options.fontSize = settings.font;
    if (active && status === 'ready') {
      fitter.current?.fit();
      if (!showSearch) t.focus();
    }
  }, [settings.theme, settings.font, active, status, showSearch]);
  function setup() {
    const root = el.current!;
    const t = new Terminal({
      fontFamily: 'JetBrains Mono, Menlo, monospace',
      fontSize: settings.font,
      scrollback: 5000,
      cursorBlink: true,
      theme: colors[settings.theme],
      cursorStyle: 'block',
    });
    term.current = t;
    const fit = new FitAddon();
    t.loadAddon(fit);
    fitter.current = fit;
    t.open(root);
    root.setAttribute('aria-label', 'SSH 终端');
    fit.fit();
    fit.observeResize();
    t.onData(write);
    t.onResize(({ cols, rows }) => {
      size(cols + ' × ' + rows);
      const ws = sock.current;
      if (ws?.readyState === 1 && root.dataset.live === 'true')
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    t.attachCustomKeyEventHandler((e) => {
      if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && e.code === 'KeyF') {
        show(true);
        return true;
      }
      if ((e.metaKey || (e.ctrlKey && e.shiftKey)) && e.code === 'KeyC' && t.hasSelection()) {
        navigator.clipboard?.writeText(t.getSelection()).catch(() => {});
        return true;
      }
      return false;
    });
    return t;
  }
  async function start() {
    back();
    const host = normalize(h);
    setH(host);
    setStatus('connecting');
    const run = attempt.current;
    try {
      const [ticket] = await Promise.all([
        post<{ ticket: string }>('ticket'),
        (loaded ??= init()),
        document.fonts.load(settings.font + 'px "JetBrains Mono"'),
      ]);
      if (attempt.current !== run) return;
      const t = setup();
      const url = new URL(base + '/ws', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      sock.current = ws;
      let completed = false,
        verification: Verify | undefined;
      const send = (value: object) => ws.send(JSON.stringify(value));
      ws.onopen = () => {
        if (run === attempt.current)
          send({ type: 'connect', ticket: ticket.ticket, host, cols: t.cols, rows: t.rows });
      };
      ws.onmessage = (e) => {
        if (run !== attempt.current) return;
        if (e.data instanceof ArrayBuffer) {
          t.write(new Uint8Array(e.data));
          onOutput.current?.();
          return;
        }
        const msg = JSON.parse(e.data);
        if (msg.type === 'verify') {
          verification = msg;
          setCheck(msg);
          setStatus('verify');
        }
        if (msg.type === 'authenticate') {
          if (verification) trusted(verification.address, verification.fingerprint);
          setStatus('auth');
        }
        if (msg.type === 'ready') {
          session(msg.session);
          setStatus('ready');
          size(t.cols + ' × ' + t.rows);
          send({ type: 'resize', cols: t.cols, rows: t.rows });
        }
        if (msg.type === 'error' || msg.type === 'exit') {
          completed = true;
          setError(msg.message);
          setStatus('end');
          session('');
        }
      };
      ws.onclose = () => {
        if (run !== attempt.current) return;
        session('');
        setStatus('end');
        if (!completed) setError('连接已断开，请检查网络和飞牛登录状态');
      };
    } catch (e) {
      if (run === attempt.current) {
        setError(errorText(e));
        setStatus('end');
      }
    }
  }
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      ws = sock.current;
    const data = new FormData(form);
    const secret =
      h.auth === 'key' ? String(data.get('key') || '') : String(data.get('password') || '');
    if (!secret) return;
    if (ws?.readyState !== 1) {
      back();
      return;
    }
    ws.send(JSON.stringify({ type: 'auth', secret, phrase: String(data.get('phrase') || '') }));
    form.reset();
    chosen.current = null;
    setStatus('connecting');
  }
  function find(direction: number) {
    const needle = query;
    const t = term.current;
    if (!t) return;
    const buf = t.buffer.active;
    const hits: { col: number; row: number; len: number }[] = [];
    const lower = needle.toLowerCase();
    if (needle)
      for (let i = 0; i < buf.length && hits.length < 10000; i++) {
        const line = buf.getLine(i);
        if (!line) continue;
        const s = line.translateToString(true).toLowerCase();
        let from = 0,
          idx;
        while ((idx = s.indexOf(lower, from)) >= 0 && hits.length < 10000) {
          const width = (str: string) =>
            [...str].reduce(
              (w, ch) =>
                w +
                (/[\u2e80-\u9fff\uf900-\ufaff\uff01-\uff60]|\p{Extended_Pictographic}/u.test(ch)
                  ? 2
                  : 1),
              0,
            );
          hits.push({ col: width(s.slice(0, idx)), row: i, len: width(needle) });
          from = idx + needle.length;
        }
      }
    if (!hits.length) {
      count('0 / 0');
      match.current = -1;
      t.clearSelection();
      return;
    }
    match.current =
      direction === 0 ? hits.length - 1 : (match.current + direction + hits.length) % hits.length;
    const v = hits[match.current];
    t.scrollToLine(Math.max(0, v.row - Math.floor(t.rows / 2)));
    t.select(v.col, v.row, v.len);
    count(match.current + 1 + ' / ' + hits.length);
  }
  // Re-evaluate the current query on reopen and while new output arrives.
  useEffect(() => {
    if (!showSearch || status !== 'ready' || !query) {
      count('');
      return;
    }
    find(0);
    let timer: number | undefined;
    onOutput.current = () => {
      if (timer === undefined)
        timer = window.setTimeout(() => {
          timer = undefined;
          find(0);
        }, 250);
    };
    return () => {
      window.clearTimeout(timer);
      onOutput.current = null;
      term.current?.clearSelection();
    };
  }, [showSearch, status, query]);
  const ready = status === 'ready';
  return (
    <section
      className={'pane ' + (active ? 'focused ' : '') + (split ? 'divided' : '')}
      onPointerDown={onFocus}
      onFocus={onFocus}
    >
      {split && (
        <header className="pane-bar">
          <span>{status === 'idle' ? '新连接' : title}</span>
          <Icon label="关闭窗格" action={close}>
            <X />
          </Icon>
        </header>
      )}
      <div className="inner">
        <div
          className={'screen ' + (ready ? 'visible' : '')}
          ref={el}
          data-live={String(ready)}
          aria-label="SSH 终端"
          onPasteCapture={(e) => {
            e.preventDefault();
            e.stopPropagation();
            paste(e.clipboardData.getData('text/plain'));
          }}
          onClickCapture={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.stopPropagation();
              e.preventDefault();
            }
          }}
        />
        {ready && showSearch && (
          <div className="finder">
            <Search />
            <input
              placeholder="搜索终端输出"
              autoFocus
              value={query}
              onKeyDown={(e) => {
                if (e.key === 'Enter') find(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') show(false);
              }}
              onChange={(e) => {
                querySet(e.target.value);
              }}
            />
            <small>{counter}</small>
            <Icon label="上一处" action={() => find(-1)}>
              <ChevronUp />
            </Icon>
            <Icon label="下一处" action={() => find(1)}>
              <ChevronDown />
            </Icon>
            <Icon label="关闭查找" action={() => show(false)}>
              <X />
            </Icon>
          </div>
        )}
        {!ready && (
          <div className="viewport">
            <div className="connect">
              {status === 'idle' ? (
                <>
                  <div className="intro">
                    <div className="emblem">
                      <Monitor />
                    </div>
                    <div>
                      <h1>SSH 连接</h1>
                      <p>登录本机 NAS 或远程服务器</p>
                    </div>
                  </div>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      start();
                    }}
                  >
                    <HostFields value={h} change={setH} more={false} />
                    <div className="form-actions">
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => edit(normalize(h))}
                      >
                        <Plus />
                        保存主机
                      </button>
                      <button className="primary">
                        连接
                        <ArrowRight />
                      </button>
                    </div>
                  </form>
                  <div className="hint">
                    <ShieldCheck />
                    先验证主机指纹，密码和私钥不保存
                  </div>
                </>
              ) : (
                <>
                  <div className="intro">
                    <div className="emblem">
                      {status === 'verify' ? (
                        <ShieldQuestion />
                      ) : status === 'end' ? (
                        <AlertCircle />
                      ) : status === 'auth' ? (
                        <KeyRound />
                      ) : (
                        <LoaderCircle className="spin" />
                      )}
                    </div>
                    <div>
                      <h1>
                        {
                          {
                            verify: '确认服务器指纹',
                            auth: '身份验证',
                            connecting: '正在连接',
                            end: '连接已结束',
                          }[status]
                        }
                      </h1>
                      <p className="mono wrap">{target}</p>
                    </div>
                  </div>
                  {status === 'verify' && check && (
                    <>
                      <div className="fingerprint">
                        <small>{check.algorithm}</small>
                        <code>{check.fingerprint}</code>
                      </div>
                      <p>首次连接，请与服务器管理员提供的指纹核对。一致后才信任并保存。</p>
                      <div className="form-actions">
                        <button className="secondary" onClick={back}>
                          取消
                        </button>
                        <button
                          className="primary"
                          onClick={() => {
                            if (sock.current?.readyState === 1) {
                              sock.current.send(
                                JSON.stringify({ type: 'trust', fingerprint: check.fingerprint }),
                              );
                              setStatus('connecting');
                            }
                          }}
                        >
                          指纹一致，继续
                        </button>
                      </div>
                    </>
                  )}
                  {status === 'auth' && (
                    <form onSubmit={login} autoComplete="off">
                      {h.auth === 'password' ? (
                        <Secret field="password" label="SSH 密码" />
                      ) : (
                        <>
                          <label>
                            SSH 私钥
                            <textarea
                              name="key"
                              rows={4}
                              maxLength={65536}
                              required
                              spellCheck={false}
                              autoComplete="off"
                              placeholder="粘贴私钥或选择本地文件"
                            />
                          </label>
                          <input
                            type="file"
                            aria-label="选择私钥文件"
                            onChange={async (e) => {
                              const file = e.target.files?.[0],
                                form = e.target.form;
                              if (!file || !form) return;
                              if (file.size > 65536) {
                                alert('私钥不能超过 64 KiB');
                                return;
                              }
                              chosen.current = file;
                              const s = await file.text();
                              if (chosen.current === file)
                                (form.elements.namedItem('key') as HTMLTextAreaElement).value = s;
                            }}
                          />
                          <Secret field="phrase" label="私钥口令（可选）" />
                        </>
                      )}
                      <div className="form-actions">
                        <button type="button" className="secondary" onClick={back}>
                          取消
                        </button>
                        <button className="primary">
                          登录
                          <ArrowRight />
                        </button>
                      </div>
                      <div className="hint">
                        <ShieldCheck />
                        仅供本次 SSH 会话使用
                      </div>
                    </form>
                  )}
                  {status === 'connecting' && (
                    <button className="secondary" onClick={back}>
                      取消连接
                    </button>
                  )}
                  {status === 'end' && (
                    <>
                      <p role="alert" className="wrap">
                        {error}
                      </p>
                      <div className="form-actions">
                        <button className="secondary" onClick={back}>
                          返回
                        </button>
                        <button className="primary" onClick={start}>
                          <RefreshCw />
                          重新连接
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
      {ready && (
        <div className="softkeys">
          {[
            ['Esc', '\x1b'],
            ['Tab', '\t'],
            ['Ctrl', ''],
            ['←', '\x1b[D'],
            ['↑', '\x1b[A'],
            ['↓', '\x1b[B'],
            ['→', '\x1b[C'],
            ['↵', '\r'],
          ].map(([k, v]) => (
            <button
              key={k}
              className={k === 'Ctrl' && ctrl ? 'active' : ''}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => {
                if (k === 'Ctrl') {
                  ctrlRef.current = !ctrl;
                  ctrlSet(!ctrl);
                } else write(v);
                term.current?.focus();
              }}
            >
              {k}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
