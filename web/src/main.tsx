import { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Plus,
  Settings,
  Star,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Search,
  SquareTerminal,
  X,
  Terminal,
  Columns2,
  Rows2,
  HardDrive,
  FolderOpen,
  MoreHorizontal,
  ShieldCheck,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
} from 'lucide-react';
import {
  type Profile,
  type Host,
  type Info,
  type State,
  localHost,
  defaultState,
  base,
  post,
  filterHosts,
  groupHosts,
  errorText,
  browserSafe,
} from './model';
import { type Handle, Pane } from './Pane';
import { Icon } from './common';
import { Dialogs, type Dialog } from './Dialogs';
import { Files } from './Files';
import './style.css';

let serial = 0;
function make(host = localHost) {
  return { id: ++serial, seed: { ...host } };
}
type Tab = { id: number; panes: ReturnType<typeof make>[]; focus: number; axis: 'row' | 'column' };
function fresh(h = localHost): Tab {
  const p = make(h);
  return { id: p.id, panes: [p], focus: p.id, axis: 'row' };
}
const start = fresh();
function App() {
  const [tabs, setTabs] = useState([start]),
    [selected, select] = useState(start.id);
  const [info, report] = useState<Record<number, Info>>({}),
    [dlg, dialog] = useState<Dialog | null>(null);
  const [state, load] = useState<State>(defaultState),
    [loaded, ready] = useState(false),
    [err, error] = useState('');
  const [collapsed, collapse] = useState(false),
    [drawer, toggle] = useState(false),
    [query, setQuery] = useState(''),
    [files, showFiles] = useState(false);
  const [folded, fold] = useState<string[]>([]);
  const refs = useRef(new Map<number, Handle>()),
    search = useRef<HTMLInputElement>(null),
    strip = useRef<HTMLDivElement>(null);
  const tab = tabs.find((t) => t.id === selected)!,
    current = info[tab.focus],
    online = current?.status === 'ready';
  const p = state.profile;
  useEffect(() => {
    if (!browserSafe()) {
      error('请使用 HTTPS 地址访问飞牛桌面。通过 HTTP 传输 SSH 凭据不安全。');
      return;
    }
    post<State>('profile')
      .then((data) => {
        load(data);
        ready(true);
      })
      .catch((e) => error(errorText(e)));
  }, []);
  async function save(next: Profile) {
    const result = await post<{ version: number }>('save', {
      version: state.version,
      profile: next,
    });
    load((s) => ({ ...s, profile: next, version: result.version }));
  }
  const liveCount = Object.values(info).filter((i) => i.status === 'ready').length;
  function activate(id: number) {
    select(id);
    showFiles(false);
    toggle(false);
  }
  function newTab(host = localHost) {
    if (tabs.reduce((n, t) => n + t.panes.length, 0) >= 8) {
      alert('每个用户最多同时打开 8 个终端');
      return;
    }
    const t = fresh(host);
    setTabs([...tabs, t]);
    activate(t.id);
  }
  function open(host: Host) {
    if (!current || current.status === 'idle' || current.status === 'end') {
      const pane = make(host);
      setTabs(
        tabs.map((t) =>
          t.id === tab.id
            ? { ...t, panes: t.panes.map((v) => (v.id === tab.focus ? pane : v)), focus: pane.id }
            : t,
        ),
      );
      report((prev) => {
        const next = { ...prev };
        delete next[tab.focus];
        return next;
      });
      toggle(false);
    } else newTab(host);
  }
  function split(axis: Tab['axis']) {
    if (tab.panes.length === 2) {
      setTabs(tabs.map((t) => (t.id === tab.id ? { ...t, axis } : t)));
      return;
    }
    if (tabs.reduce((n, t) => n + t.panes.length, 0) >= 8) return alert('已达到 8 个终端上限');
    const pane = make();
    showFiles(false);
    setTabs(
      tabs.map((t) =>
        t.id === tab.id ? { ...t, axis, panes: [...t.panes, pane], focus: pane.id } : t,
      ),
    );
  }
  function close(t: Tab, pane?: number) {
    const ids = t.panes.filter((p) => pane === undefined || p.id === pane).map((p) => p.id);
    if (
      ids.some((k) => info[k]?.status === 'ready') &&
      !confirm('确定断开所选 SSH 会话？未使用 tmux 的前台任务可能中止。')
    )
      return;
    const left = t.panes.filter((p) => !ids.includes(p.id));
    if (left.length) {
      setTabs((ts) =>
        ts.map((row) => (row.id === t.id ? { ...row, panes: left, focus: left[0].id } : row)),
      );
    } else {
      const next = tabs.filter((row) => row.id !== t.id);
      if (!next.length) next.push(fresh());
      setTabs(next);
      if (selected === t.id) select(next[Math.min(tabs.indexOf(t), next.length - 1)].id);
    }
    report((prev) => {
      const next = { ...prev };
      ids.forEach((id) => delete next[id]);
      return next;
    });
    showFiles(false);
  }
  function focusHost() {
    collapse(false);
    if (matchMedia('(max-width:720px)').matches) toggle(true);
    requestAnimationFrame(() => search.current?.focus());
  }
  function edit(h: Host) {
    toggle(false);
    dialog({ type: 'host', host: h });
  }
  function doSearch() {
    refs.current.get(tab.focus)?.search();
  }
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') toggle(false);
      if (dlg || e.defaultPrevented) return;
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        !(e.target as HTMLElement)?.closest('.screen')
      ) {
        e.preventDefault();
        focusHost();
      }
    };
    const leave = (e: BeforeUnloadEvent) => {
      if (liveCount) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('keydown', keys);
    window.addEventListener('beforeunload', leave);
    return () => {
      window.removeEventListener('keydown', keys);
      window.removeEventListener('beforeunload', leave);
    };
  }, [liveCount, dlg]);
  useEffect(() => {
    strip.current
      ?.querySelector('.selected')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!dlg) refs.current.get(tab.focus)?.focus();
  }, [selected, tab.focus, dlg]);
  if (!loaded)
    return (
      <div className="waiting">
        <img src={base + '/logo.svg'} width={64} />
        <h2>GhostTerm</h2>
        {err ? (
          <>
            <p>{err}</p>
            <button className="primary" onClick={() => location.reload()}>
              重试
            </button>
          </>
        ) : (
          <LoaderCircle className="spin" />
        )}
      </div>
    );
  const groups = groupHosts(filterHosts(p.hosts, query));
  return (
    <div
      className={'shell ' + (collapsed ? 'rail ' : '') + (drawer ? 'drawer ' : '')}
      data-theme={p.theme}
    >
      {drawer && <button className="scrim" aria-label="关闭导航" onClick={() => toggle(false)} />}
      <aside className="sidebar">
        <div className="brand">
          <img src={base + '/logo.svg'} width={28} height={28} alt="" />
          <b>GhostTerm</b>
          <Icon
            label="收起侧栏"
            action={() => {
              toggle(false);
              collapse(true);
            }}
          >
            <PanelLeftClose />
          </Icon>
        </div>
        <div className="side-tools">
          <div className="search">
            <Search />
            <input
              ref={search}
              aria-label="搜索主机"
              placeholder="搜索主机"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query ? (
              <Icon label="清空" action={() => setQuery('')}>
                <X />
              </Icon>
            ) : (
              <kbd>⌘ K</kbd>
            )}
          </div>
          <Icon label="添加主机" action={() => edit({ ...localHost, host: '', name: '' })}>
            <Plus />
          </Icon>
        </div>
        <nav>
          <div className="group-label">快捷访问</div>
          <button className="navitem" aria-label="本机 NAS" onClick={() => open(localHost)}>
            <HardDrive />
            <span>本机 NAS</span>
            <small>SSH</small>
          </button>
          {groups.map(([group, items]) => (
            <div key={group}>
              <button
                className="group-label toggle"
                aria-expanded={!folded.includes(group)}
                onClick={() =>
                  fold(
                    folded.includes(group) ? folded.filter((v) => v !== group) : [...folded, group],
                  )
                }
              >
                {folded.includes(group) ? <ChevronRight /> : <ChevronDown />}
                {group}
                <small>{items.length}</small>
              </button>
              {(!folded.includes(group) || query) &&
                items.map((h) => (
                  <div key={h.id} className="saved-row">
                    <button
                      className="navitem saved"
                      title={h.note || h.name}
                      onClick={() => open(h)}
                    >
                      {h.favorite ? <Star className="star" /> : <Server />}
                      <span>
                        {h.name}
                        <small className="mono">
                          {h.user}@{h.host}
                        </small>
                      </span>
                    </button>
                    <Icon label={'编辑 ' + h.name} action={() => edit(h)}>
                      <MoreHorizontal />
                    </Icon>
                  </div>
                ))}
            </div>
          ))}
          {!groups.length &&
            (query ? (
              <div className="empty">未找到匹配的主机</div>
            ) : (
              <>
                <div className="group-label">我的主机</div>
                <button
                  className="navitem muted"
                  onClick={() => edit({ ...localHost, host: '', name: '' })}
                >
                  <Plus />
                  添加远程主机
                </button>
              </>
            ))}
        </nav>
        <footer>
          <button
            className="navitem"
            onClick={() => {
              toggle(false);
              dialog({ type: 'snippets' });
            }}
          >
            <SquareTerminal />
            常用命令
          </button>
          <button
            className="navitem"
            onClick={() => {
              toggle(false);
              dialog({ type: 'settings' });
            }}
          >
            <Settings />
            设置<small>v0.1.0</small>
          </button>
        </footer>
      </aside>
      <main>
        <header className="topbar">
          <Icon
            className="expand"
            label="展开侧栏"
            action={() => {
              collapse(false);
              toggle(matchMedia('(max-width:720px)').matches);
            }}
          >
            <PanelLeftOpen />
          </Icon>
          <div className="tabs" ref={strip}>
            {tabs.map((t) => (
              <div key={t.id} className={'tab ' + (selected === t.id ? 'selected' : '')}>
                <button title={info[t.focus]?.target} onClick={() => activate(t.id)}>
                  {info[t.focus]?.status === 'ready' ? <i className="dot" /> : <Terminal />}
                  <span>
                    {info[t.focus]?.name || '新连接'}
                    {t.panes.length > 1 ? ' · 2' : ''}
                  </span>
                </button>
                <Icon label="关闭标签" action={() => close(t)}>
                  <X />
                </Icon>
              </div>
            ))}
          </div>
          <Icon label="新建标签" action={() => newTab()}>
            <Plus />
          </Icon>
          <div className="tools">
            {online && (
              <>
                <Icon label="查找终端输出" action={doSearch}>
                  <Search />
                </Icon>
                <Icon label="SFTP 文件" active={files} action={() => showFiles(!files)}>
                  <FolderOpen />
                </Icon>
              </>
            )}
            <Icon label="左右分屏" action={() => split('row')}>
              <Columns2 />
            </Icon>
            <Icon label="上下分屏" action={() => split('column')}>
              <Rows2 />
            </Icon>
            <Icon label="偏好设置" action={() => dialog({ type: 'settings' })}>
              <Settings />
            </Icon>
          </div>
        </header>
        <div className="workspace">
          <div className="deck">
            {tabs.map((t) => (
              <div key={t.id} className={'panes ' + t.axis} hidden={selected !== t.id}>
                {t.panes.map((pane) => (
                  <Pane
                    key={pane.id}
                    ref={(r) => {
                      if (r) refs.current.set(pane.id, r);
                      else refs.current.delete(pane.id);
                    }}
                    seed={pane.seed}
                    split={t.panes.length > 1}
                    active={selected === t.id && t.focus === pane.id}
                    onFocus={() => {
                      if (t.focus !== pane.id) {
                        showFiles(false);
                        setTabs((ts) =>
                          ts.map((row) => (row.id === t.id ? { ...row, focus: pane.id } : row)),
                        );
                      }
                    }}
                    settings={p}
                    edit={edit}
                    close={() => close(t, pane.id)}
                    trusted={(addr, fp) =>
                      load((prev) => ({ ...prev, pins: { ...prev.pins, [addr]: fp } }))
                    }
                    setInfo={(i) => report((prev) => ({ ...prev, [pane.id]: i }))}
                  />
                ))}
              </div>
            ))}
          </div>
          {files && online && current.session && (
            <Files
              key={current.session}
              sid={current.session}
              target={current.target}
              close={() => showFiles(false)}
            />
          )}
        </div>
        <footer className="statusbar">
          <i className={'dot ' + (online ? '' : 'offline')} />
          <span>
            {online
              ? current.target
              : current?.status === 'connecting'
                ? '正在连接'
                : current?.status === 'end'
                  ? '已断开'
                  : '未连接'}
          </span>
          <div />
          <span className="wide">{online ? current.size : 'Ghostty VT'}</span>
          <span>UTF-8</span>
          <span>
            <ShieldCheck />
            {online ? 'SSH' : '管理员'}
          </span>
        </footer>
      </main>
      {dlg && (
        <Dialogs
          dialog={dlg}
          close={() => dialog(null)}
          state={state}
          save={save}
          insert={online ? (s) => refs.current.get(tab.focus)?.send(s) : undefined}
          forget={(addr) =>
            load((prev) => {
              const pins = { ...prev.pins };
              delete pins[addr];
              return { ...prev, pins };
            })
          }
        />
      )}
    </div>
  );
}
createRoot(document.getElementById('app')!).render(<App />);
