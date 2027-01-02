export const base = '/app/ghostterm';
export type Host = {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  group: string;
  favorite: boolean;
  auth: 'password';
  tmux: string;
  note: string;
};
export type Snippet = { name: string; text: string };
export type Profile = {
  hosts: Host[];
  snippets: Snippet[];
  theme: 'night' | 'ocean' | 'dawn';
  font: number;
};
export type State = { profile: Profile; version: number; pins: Record<string, string> };
export type Status = 'idle' | 'connecting' | 'verify' | 'auth' | 'ready' | 'end';
export type Info = {
  status: Status;
  name: string;
  target: string;
  session?: string;
  size?: string;
};
export const localHost: Host = {
  id: '',
  name: '本机 NAS',
  host: '127.0.0.1',
  port: 22,
  user: '',
  group: '',
  favorite: false,
  auth: 'password',
  tmux: '',
  note: '',
};
export const defaultState: State = {
  version: 0,
  profile: { hosts: [], snippets: [], theme: 'night', font: 14 },
  pins: {},
};
export const uuid = () => crypto.randomUUID().replaceAll('-', '');
export function normalize(h: Host): Host {
  const host = h.host
    .trim()
    .replace(/^\[(.*)\]$/, '$1')
    .toLowerCase();
  return {
    ...h,
    auth: 'password',
    host,
    user: h.user.trim(),
    group: h.group.trim(),
    tmux: h.tmux.trim(),
    note: h.note.trim(),
    name: h.name.trim() || host,
  };
}
export function filterHosts(items: Host[], search: string) {
  const q = search.trim().toLowerCase();
  return items
    .filter((h) => [h.name, h.user, h.host, h.group, h.note].join(' ').toLowerCase().includes(q))
    .sort(
      (a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, 'zh-CN'),
    );
}
export function groupHosts(items: Host[]) {
  const groups = new Map<string, Host[]>();
  for (const h of items) {
    const key = h.favorite ? '收藏' : h.group || '我的主机';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(h);
  }
  return [...groups.entries()];
}
export function bytes(n: number) {
  return n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1048576).toFixed(1) + ' MiB';
}
export function join(dir: string, name: string) {
  return (dir === '/' ? '' : dir) + '/' + name;
}
export function validSnippet(value: string) {
  return value.trim().length > 0 && !/[\p{Cc}\p{Cf}]/u.test(value);
}
export function browserSafe() {
  return (
    location.protocol === 'https:' ||
    ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
  );
}
export async function request(
  path: string,
  body: object = {},
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<Response> {
  if (!browserSafe()) throw Error('请使用 HTTPS 打开飞牛桌面，以保护 SSH 凭据。');
  const raw = body instanceof Blob;
  const res = await fetch(base + '/api/' + path, {
    method: 'POST',
    redirect: 'error',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'X-GhostTerm': '1',
      'Content-Type': raw ? 'application/octet-stream' : 'application/json',
      ...headers,
    },
    body: raw ? body : JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const reason = (await res.text()).trim();
    throw Error(
      (reason.length < 140 && !reason.includes('<') && reason) || '请求失败，请检查登录状态',
    );
  }
  return res;
}
export async function post<T>(path: string, body: object = {}): Promise<T> {
  return (await request(path, body)).json();
}
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : '操作失败，请重试';
}
