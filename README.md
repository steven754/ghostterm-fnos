<p align="center"><img src="fnos/ghostterm/ICON_256.PNG" width="82" alt="GhostTerm 图标"></p>

# GhostTerm

在飞牛 fnOS 桌面里打开 SSH 终端。左边连接一台开发服务器，右边登录 NAS 本机，两边使用各自的账号。要传文件时，点当前窗格上方的文件夹，直接使用这条 SSH 连接。

![在分屏中分别连接开发服务器和本机 NAS](docs/split.png)

**0.1.0 · 本地调试版**　支持构建 Linux x86-64 和 ARM64 的原生 FPK。已进行本地联调和包结构检查，仍需飞牛设备验收，尚未上架。截图来自真实界面，主机、文件和命令输出均为隔离测试环境中的示例数据。

GhostTerm 由 steven754 独立开发，使用 [ghostty-web](https://github.com/coder/ghostty-web) 和 [Ghostty](https://github.com/ghostty-org/ghostty) 的 WebAssembly 终端解析器。它是面向飞牛的第三方 SSH 客户端，功能范围见下文。NAS 无需 Docker、Node.js 或额外 Web 服务端口。

## 连接第一台主机

1. 确认目标主机已启用 SSH，准备一个允许登录的账号。应用不会自动开启 NAS 的 SSH 服务，也不会修改 SSH 配置。
2. 安装自行构建的本地调试包后，通过 **HTTPS** 登录飞牛管理员桌面，打开 **GhostTerm**。应用入口为同源的 `/app/ghostterm`，需要支持 WebSocket 的飞牛统一网关。
3. 选 **本机 NAS** 可填入 `127.0.0.1` 和默认端口 `22`。如果 SSH 改过端口或只监听特定网卡，请填写实际值。连接其他服务器时，填写 **NAS 能够访问** 的 IP 或域名、端口及对方的 SSH 用户名。
4. 选择密码或私钥，点击 **连接**。先通过可信渠道与服务器管理员核对 SHA256 主机指纹。首次确认后才会弹出登录框，私钥支持选择本地文件和输入解密口令。
5. 可用 **保存主机** 记录地址、用户名、分组、收藏和认证方式。下次点击侧栏记录即可预填连接信息。每次连接仍需输入凭据。

![SSH 连接表单](docs/connect.png)

## 终端操作

| 操作 | 用法 |
| --- | --- |
| 多标签和分屏 | 用顶部加号新建标签。每个标签可左右或上下分成两个窗格。点击目标窗格后，状态栏显示当前连接。窄屏自动纵向排列。 |
| 常用命令 | 在侧栏添加单行命令。填入后可先检查或修改，按回车才提交。粘贴含换行的文本时需要确认。 |
| 查找和复制 | 点击放大镜，或在终端内按 ⌘F / Ctrl+Shift+F。回车查下一处，Shift+回车查上一处。选中文本后可用 ⌘C / Ctrl+Shift+C 复制。 |
| 文件传输 | 选择已登录的终端，打开 SFTP 文件面板。可浏览目录、上传、点击普通文件下载。上传不会覆盖同名文件。 |
| 保留任务 | 在保存主机时指定 tmux 会话名。目标机需要已安装 tmux。再次登录同一用户和同一会话名可接回仍在运行的任务。 |
| 外观 | 在设置中选择夜幕、深海、晨光或调整 11–24 px 字号。 |
| 手机 | 底部提供 Esc、Tab、Ctrl、方向键和回车。点 Ctrl 后再输入一个英文字母可发送相应组合键。 |

![SFTP 文件面板](docs/sftp.png)

<details>
<summary>查看手机布局</summary>

<p>
  <img src="docs/mobile.png" width="300" alt="手机端新连接">
  <img src="docs/mobile-terminal.png" width="300" alt="手机端终端和快捷键">
</p>
</details>

## 权限与数据

- **访问边界**　仅允许飞牛管理员打开。服务以专用包用户运行，只监听 `${TRIM_APPDEST}/app.sock`。飞牛校验登录状态，应用校验网关用户、管理员权限及请求来源。每个 WebSocket 使用绑定用户和来源的 30 秒一次性票据。不要把该套接字直接映射到公网。
- **登录凭据**　浏览器经 HTTPS/WSS 把当次凭据交给 NAS 上的 GhostTerm，随后由 NAS 发起 SSH。NAS 后端会在内存中处理密码、私钥和解密口令。请仅在可信 NAS 和可信浏览器中使用，优先选用专用的低权限 SSH 密钥。应用不把登录凭据、终端输入和输出写入数据库或应用日志。目标机的 Shell 历史和审计规则独立生效。
- **持久化**　主机资料、常用命令、配色、字号和已确认的指纹按飞牛 UID 存入 `${TRIM_PKGVAR}/ghostterm.db`。这些字段是明文，请勿在名称、备注或命令中填写密钥。删除主机记录会保留已验证的指纹。若服务器换钥，请先独立核实新指纹，再到设置移除旧记录。
- **会话**　每位用户最多同时使用 8 个终端，每分钟最多申请 16 张连接票据。约 30 分钟没有终端输入或文件操作会断开空闲连接。关闭标签或刷新也会断开普通 SSH 会话，长任务建议使用 tmux。
- **文件**　权限由目标 SSH 账号决定。每次只传输一个文件，单个文件最多 128 MiB，每个目录最多展示 3000 项。下载会使用浏览器内存。传输中断可能留下不完整的远程文件，超过 5 分钟的阻塞操作会关闭对应 SSH 连接。系统网关或已有反向代理可能有更小的上传限制。
- **兼容性**　包清单将最低系统版本设为 `1.2.0401`，实际以统一网关和设备验收情况为准。使用现代浏览器并启用 WebAssembly。支持 SSH 密码或私钥认证，暂不支持交互式多因素认证、跳板机或 SSH Agent 转发。Shell、自动补全、Git 分支提示和 Starship 由目标机的账号配置决定。

## 构建和本地验证

准备 Go 1.26、Node.js 24 或 26、npm、Python 3.10+、Bash、`shasum` 和飞牛官方 [fnpack](https://developer.fnnas.com/docs/)（需支持 --nosign）。以下命令在仓库根目录执行。

```sh
npm ci --ignore-scripts
go mod download
npm run build
npm test
go mod verify
go vet ./...
go test -race -count=1 ./...
python3 scripts/smoke.py
```

前端构建会将 JS、样式、字体、WASM 和开源声明整理到 `web/build`，供 Go 编译时嵌入。并发检测需要本机支持 Go 的 race detector 和 C 编译器。启动检查需要以普通用户运行，它会在临时目录创建 Unix 套接字和全新的数据库。

需要检查界面时，在装有 Playwright WebKit 的 macOS 或 Linux 开发机上执行以下命令。测试进程只连接本机临时 SSH 服务，使用临时密钥和内存文件系统，示例命令不会交给实际 Shell 执行。

```sh
./node_modules/.bin/playwright install webkit
npm run test:ui
```

生成双架构本地调试包和校验文件，已将 fnpack 放入 PATH 时可以省去 FNPACK 变量。

```sh
FNPACK=/path/to/fnpack ./scripts/package.sh
(cd dist && shasum -a 256 -c SHA256SUMS)
```

| NAS 处理器 | 本地产物 |
| --- | --- |
| Intel / AMD 64 位 | `dist/ghostterm-0.1.0-amd64-local.fpk` |
| ARM 64 位 | `dist/ghostterm-0.1.0-arm64-local.fpk` |

脚本使用官方 `fnpack build --nosign`。**未签名包仅供本地调试，不应分发或发布。** 打包脚本检查 ELF 架构、应用身份、嵌入的静态资源、图标、生命周期脚本和统一网关配置。签名、实机测试和应用中心审核需单独完成。

## 常见问题

**能打开桌面，应用提示需要 HTTPS 或来源不匹配。** 请使用可信的 HTTPS 地址打开飞牛。若经代理访问，确认它保留原始 Host（含非默认端口）、Origin 和 WebSocket 升级头，并把请求交给[飞牛统一网关](https://developer.fnnas.com/docs/core-concepts/gateway-registration/)。

**能打开应用，连接本机却失败。** 检查 SSH 监听地址、实际端口及账号是否具备 SSH 登录权限。飞牛桌面的登录状态只用于进入应用，终端需要单独认证。

**终端正常，文件面板失败。** 请确认目标机启用 SFTP 子系统、当前用户能访问该目录，并检查服务器允许的每连接通道数。

## 开源许可

项目代码使用 [MIT 许可](LICENSE)。感谢 [Ghostty](https://github.com/ghostty-org/ghostty)、[ghostty-web](https://github.com/coder/ghostty-web)、[JetBrains Mono](https://www.jetbrains.com/lp/mono/) 及相关开源项目。详见 [NOTICE](NOTICE)、[licenses](licenses) 和应用内的 **设置 → 开源许可**。更新 Go 依赖后运行 `python3 scripts/go-licenses.py` 刷新后端许可清单。
