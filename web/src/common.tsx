import { useEffect, useRef, type ReactNode } from 'react';
import { X, Eye, EyeOff, KeyRound, LockKeyhole } from 'lucide-react';
import { useState } from 'react';
import type { Host } from './model';

export function Icon({
  label,
  children,
  action,
  disabled,
  active,
  className = '',
}: {
  label: string;
  children: ReactNode;
  action: () => void;
  disabled?: boolean;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={'icon ' + (active ? 'active ' : '') + className}
      title={label}
      aria-label={label}
      onClick={action}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
export function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="heading">
        <h2>{title}</h2>
        <Icon label="关闭对话框" action={close}>
          <X />
        </Icon>
      </header>
      {children}
    </dialog>
  );
}
export function Secret({ label, field }: { label: string; field: string }) {
  const [shown, toggle] = useState(false);
  return (
    <label>
      {label}
      <div className="password">
        <input
          required={field === 'password'}
          type={shown ? 'text' : 'password'}
          name={field}
          autoComplete="new-password"
          maxLength={2048}
          autoFocus={field === 'password'}
        />
        <Icon label={shown ? '隐藏' : '显示'} action={() => toggle(!shown)}>
          {shown ? <EyeOff /> : <Eye />}
        </Icon>
      </div>
    </label>
  );
}
export function HostFields({
  value: h,
  change,
  more = true,
}: {
  value: Host;
  change: (h: Host) => void;
  more?: boolean;
}) {
  function set(next: Partial<Host>) {
    change({ ...h, ...next });
  }
  return (
    <>
      {more && (
        <div className="cols">
          <label>
            主机名称
            <input
              required
              maxLength={48}
              placeholder="例如 开发服务器"
              value={h.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label>
            分组
            <input
              value={h.group}
              maxLength={28}
              placeholder="我的主机"
              onChange={(e) => set({ group: e.target.value })}
            />
          </label>
        </div>
      )}
      <div className="cols address">
        <label>
          主机地址
          <input
            required
            value={h.host}
            autoCapitalize="off"
            spellCheck={false}
            autoCorrect="off"
            placeholder="IP 地址或域名"
            maxLength={253}
            onChange={(e) => set({ host: e.target.value, ...(!more ? { name: '', id: '' } : {}) })}
          />
        </label>
        <label>
          端口
          <input
            required
            type="number"
            inputMode="numeric"
            value={h.port || ''}
            min="1"
            max="65535"
            onChange={(e) => set({ port: Number(e.target.value) })}
          />
        </label>
      </div>
      <div className="cols auth-row">
        <label>
          用户名
          <input
            required
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            pattern="\S+"
            value={h.user}
            placeholder="SSH 用户名"
            maxLength={80}
            onChange={(e) => set({ user: e.target.value })}
          />
        </label>
        <div>
          <span className="field">认证方式</span>
          <div className="segment">
            <button
              type="button"
              aria-pressed={h.auth === 'password'}
              onClick={() => set({ auth: 'password' })}
            >
              <LockKeyhole />
              密码
            </button>
            <button
              type="button"
              aria-pressed={h.auth === 'key'}
              onClick={() => set({ auth: 'key' })}
            >
              <KeyRound />
              私钥
            </button>
          </div>
        </div>
      </div>
      {more && (
        <>
          <label>
            tmux 会话名（可选）
            <input
              value={h.tmux}
              onChange={(e) => set({ tmux: e.target.value })}
              pattern="[A-Za-z0-9_][A-Za-z0-9_\-]{0,47}"
              placeholder="目标需已安装 tmux，留空使用默认 Shell"
            />
          </label>
          <label>
            备注
            <input value={h.note} maxLength={180} onChange={(e) => set({ note: e.target.value })} />
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={h.favorite}
              onChange={(e) => set({ favorite: e.target.checked })}
            />
            加入收藏
          </label>
        </>
      )}
    </>
  );
}
