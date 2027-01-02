import { useState } from 'react';
import { Trash2, Plus, CornerDownLeft, Copy, ExternalLink, ShieldCheck } from 'lucide-react';
import {
  type Host,
  type Profile,
  type State,
  base,
  normalize,
  uuid,
  post,
  errorText,
  validSnippet,
} from './model';
import { HostFields, Modal, Icon } from './common';

export type Dialog = { type: 'host'; host: Host } | { type: 'settings' } | { type: 'snippets' };
type Props = {
  dialog: Dialog;
  close: () => void;
  state: State;
  save: (p: Profile) => Promise<void>;
  insert?: (cmd: string) => void;
  forget: (a: string) => void;
};
export function Dialogs({ dialog, close, state, save, insert, forget }: Props) {
  const [p, setP] = useState(state.profile),
    [error, showError] = useState(''),
    [busy, setBusy] = useState(false);
  const [h, edit] = useState(dialog.type === 'host' ? dialog.host : null),
    [label, rename] = useState(''),
    [text, change] = useState('');
  async function run(work: () => Promise<void>) {
    setBusy(true);
    showError('');
    try {
      await work();
    } catch (e) {
      showError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function commit(next: Profile) {
    run(async () => {
      await save(next);
      close();
    });
  }
  const err = error && <p role="alert">{error}</p>;
  if (h)
    return (
      <Modal title={h.id ? '编辑主机' : '保存主机'} close={close}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const n = normalize(h);
            commit({
              ...p,
              hosts: n.id
                ? p.hosts.map((host) => (host.id === n.id ? n : host))
                : [...p.hosts, { ...n, id: uuid() }],
            });
          }}
        >
          <HostFields value={h} change={edit} />
          {err}
          <div className="form-actions">
            {h.id && (
              <button
                className="danger"
                type="button"
                disabled={busy}
                onClick={() => {
                  if (confirm('移除这条主机记录？已验证的指纹将继续保留。'))
                    commit({ ...p, hosts: p.hosts.filter((host) => host.id !== h.id) });
                }}
              >
                <Trash2 />
                删除
              </button>
            )}
            <button className="secondary" type="button" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={busy}>
              保存
            </button>
          </div>
        </form>
      </Modal>
    );
  if (dialog.type === 'snippets')
    return (
      <Modal title="常用命令" close={close}>
        <p>只填入终端，不自动执行。请勿保存密钥或密码。</p>
        <div className="rows">
          {p.snippets.map((s, i) => (
            <div className="item" key={i}>
              <div>
                <strong>{s.name}</strong>
                <code>{s.text}</code>
              </div>
              <Icon
                label="复制命令"
                action={() =>
                  navigator.clipboard
                    .writeText(s.text)
                    .catch(() => showError('无法写入剪贴板，请检查浏览器权限'))
                }
              >
                <Copy />
              </Icon>
              <Icon
                label="填入终端"
                disabled={!insert}
                action={() => {
                  insert?.(s.text);
                  close();
                }}
              >
                <CornerDownLeft />
              </Icon>
              <Icon
                label="删除命令"
                disabled={busy}
                action={() => {
                  if (confirm('删除这条常用命令？'))
                    run(async () => {
                      const n = { ...p, snippets: p.snippets.filter((_, j) => i !== j) };
                      await save(n);
                      setP(n);
                    });
                }}
              >
                <Trash2 />
              </Icon>
            </div>
          ))}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!validSnippet(text) || !label.trim()) return showError('请输入名称和单行命令');
            run(async () => {
              const n = { ...p, snippets: [...p.snippets, { name: label.trim(), text }] };
              await save(n);
              setP(n);
              rename('');
              change('');
            });
          }}
        >
          <label>
            名称
            <input
              required
              value={label}
              maxLength={40}
              onChange={(e) => rename(e.target.value)}
              placeholder="查看磁盘空间"
            />
          </label>
          <label>
            命令
            <input
              className="mono"
              spellCheck={false}
              autoComplete="off"
              required
              value={text}
              maxLength={600}
              onChange={(e) => change(e.target.value)}
              placeholder="df -h"
            />
          </label>
          {err}
          <button className="primary" disabled={busy}>
            <Plus />
            添加命令
          </button>
        </form>
      </Modal>
    );
  return (
    <Modal title="设置" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commit(p);
        }}
      >
        <div>
          <span className="field">配色</span>
          <div className="themes">
            {(['night', 'ocean', 'dawn'] as const).map((theme, i) => (
              <button
                key={theme}
                type="button"
                data-theme={theme}
                aria-pressed={p.theme === theme}
                onClick={() => setP({ ...p, theme })}
              >
                <code>❯_</code>
                {['夜幕', '深海', '晨光'][i]}
              </button>
            ))}
          </div>
        </div>
        <label>
          终端字号 · {p.font} px
          <input
            type="range"
            value={p.font}
            min={11}
            max={24}
            onChange={(e) => setP({ ...p, font: Number(e.target.value) })}
          />
        </label>
        <button className="primary" disabled={busy}>
          保存外观
        </button>
      </form>
      <h3>
        <ShieldCheck />
        已信任的服务器
      </h3>
      <div className="rows">
        {Object.entries(state.pins).map(([addr, fp]) => (
          <div key={addr} className="item">
            <div>
              <strong>{addr}</strong>
              <code>{fp}</code>
            </div>
            <Icon
              label={'移除指纹 ' + addr}
              disabled={busy}
              action={() => {
                if (
                  confirm(
                    '已通过可信渠道核实服务器更换了主机密钥？移除后，下次连接需重新核对指纹。',
                  )
                )
                  run(async () => {
                    await post('forget', { address: addr, fingerprint: fp });
                    forget(addr);
                  });
              }}
            >
              <Trash2 />
            </Icon>
          </div>
        ))}
        {!Object.keys(state.pins).length && <p>连接时确认的 SSH 主机指纹会显示在这里。</p>}
      </div>
      {err}
      <h3>GhostTerm · v0.1.1</h3>
      <p>
        steven754 独立开发的 fnOS SSH 客户端。终端通过 ghostty-web 使用 Ghostty 的解析器，与 Ghostty
        官方发行版相互独立。
      </p>
      <div className="links">
        <a target="_blank" rel="noreferrer" href="https://github.com/steven754/ghostterm-fnos">
          源码 <ExternalLink />
        </a>
        <a href="https://github.com/ghostty-org/ghostty" target="_blank" rel="noreferrer">
          Ghostty
        </a>
        <a href="https://github.com/coder/ghostty-web" target="_blank" rel="noreferrer">
          ghostty-web
        </a>
        <a href={base + '/licenses.txt'} target="_blank" rel="noreferrer">
          开源许可
        </a>
      </div>
    </Modal>
  );
}
