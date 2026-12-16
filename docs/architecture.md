# 架构与开发

## 数据路径

```text
浏览器
  ├─ 本机官方界面资源：HTML / CSS / JavaScript
  └─ 浏览器适配层
       ↕ WebSocket（HTTP POST / SSE 回退）
     本地 Node.js 网关
       ↕ 回环地址 CDP
     已运行的 Codex renderer
       ↕ 原有 electronBridge / MessagePort
     Codex App
```

前端资源从安装包只读读取，不复制进本项目，不重打包官方 App。网关不执行官方主进程入口，实际操作交给原有 App。

明暗模式、主题色和中英界面只应用于启动中心与登录页，不修改官方工作区。浏览器通过 `codex2web.appearance` 和 `codex2web.language` 两个本站存储项记住偏好。语言切换保留真实地址和路径；未知原始诊断消息不做猜测性翻译。

## 主要文件

| 文件 | 职责 |
| --- | --- |
| `src/discovery.mjs` | 安装路径、版本、资源指纹与通道检测 |
| `src/asar.mjs` | 只读访问官方归档 |
| `src/cdp.mjs` | CDP 连接、超时和待处理请求清理 |
| `src/desktop-bridge.mjs` | 选择 App renderer，注入和重建连接 |
| `src/renderer-agent.js` | 调用原有 bridge，转发消息与端口 |
| `src/server.mjs` | 认证、资源服务、客户端隔离、上传、管理接口 |
| `src/network.mjs` | 动态读取网卡地址，生成 IPv4／IPv6 访问网址和 Host 白名单 |
| `src/websocket.mjs` | 基于 Node 内置模块的 WebSocket 帧、双向 gzip、保序、心跳与背压 |
| `src/assets.mjs` | 有界资源缓存、gzip／Brotli、并发请求合并及 ETag |
| `src/storage.mjs` | 只读统计文件位置与大小，区分运行文件、只读来源和内存缓存 |
| `src/icon.mjs` | 从本机 App 启动页提取 Logo 几何路径，供页头和标签页使用 |
| `src/app-lifecycle.mjs` | App 状态检测和安全启动 |
| `web/bridge.js` | 网页调用适配、MessagePort 中继和文件输入处理 |
| `web/theme.js` | 启动中心的明暗模式、14 组配色及浏览器偏好保存 |
| `web/i18n.js` | 启动中心中英切换、首次语言检测与路径保护 |
| `.github/workflows/release.yml` | 跨平台检查后打包源码、校验文件并发布 Release |
| `outputs/start-chatgpt-9339.cmd` | 单独启动商店版 ChatGPT，调试端口仅监听本机 |
| `start-codex2web-9339.cmd` | 单独启动网关，网页端口 4237，桌面调试端口 9339 |
| `scripts/start.ps1` | 网关 CMD 的后台启动入口 |
| `scripts/independent-process.ps1` | 经 Windows WMI 创建独立隐藏进程 |
| `scripts/run-gateway.ps1` | 工作目录、运行数据目录和启动日志 |

## 消息与端口

官方 preload 使用 `dispatchEvent(new MessageEvent('message', { data }))`，其 `source=null`、`origin=''`；窗口 `postMessage` 的 source 则为同一窗口。适配层接收两者并拒绝其他窗口／iframe 的消息。

App Host 首批回复可能先于 HTTP 连接确认到达。浏览器立即注册端口接收端，待发队列则等待原生连接完成，避免丢失初始化消息或提前发送。端口数据保持顺序，二进制、BigInt 和 undefined 使用可逆编码。

新版 App 同时使用 `codex_desktop:connect-app-server-manager`，携带 `hostId`、`generation` 和 MessagePort。适配层为旧 App Host 与新版 manager 分别建立端口，并按网页客户端隔离。非 Git worker 通过原生 `subscribeToWorkerMessages` 建立共享订阅，回传时只推送给订阅该 worker 的网页客户端；客户端关闭后解除原生订阅。

默认使用同源 WebSocket：浏览器连续发出消息，网关按原生端口排队执行，避免把每条消息的顺序绑定到远程回执。独立端口与普通接口调用不共用一条执行队列。较大数据使用协商的 gzip 二进制载荷，解压后仍按接收顺序处理；这不是 `permessage-deflate` 扩展。

WebSocket 初次连接不可用时回退 HTTP／SSE。同一端口最多合并 64 条消息，通过一次本地调用顺序转发；WebSocket 在当前事件轮次后收集发送，HTTP 收集窗口 4 毫秒。WebSocket 最多同时等待 64 个回执，其余请求进入最多 8192 项、16 MiB 的队列，收到回执后继续发送，避免正常初始化突发消息触及服务端的保护上限。前台发送排队超时为 60 秒，已发请求等待回执 30 秒后会尝试恢复连接。大请求和回复可压缩；SSE 的 gzip 使用 `Z_SYNC_FLUSH`，保持事件即时到达。两种传输均限制队列和数据大小，异常时明确报错，不静默重试写操作。

网关为每个已连接的网页保存单独的下行序列。事件和 WebSocket 回执在交给网络前写入内存，覆盖已写入旧连接却未送达的尾段。网页分发消息后推进游标。续连先按序补收，再收到握手完成消息及网关最后受理的请求号。原有 MessagePort 和等待回执的 Promise 继续工作。SSE 也使用此游标，独立 HTTP POST 的结果无法确认时会重建。

每页最多缓存 4096 条、4 MiB 序列化数据，全网关最多缓存 32768 条、32 MiB。超出限制时淘汰最早记录。断线后保留原生端口、订阅和记录 10 分钟。网页回到前台时验证现有 WebSocket，4.5 秒未响应便尝试接替旧连接。需要重建时等待前台可见及网关就绪。

## 资源与弱网性能

官方资源异步读取，避免大文件读取阻塞消息转发。网关启动时预热首页引用的少量脚本／样式；64 MiB 内存缓存合并重复读取和压缩请求。页面使用包含 App 资源指纹的基础路径，静态资源可在浏览器长期缓存；更新指纹后使用新路径。未带版本的资源用 ETag 重新验证。HTML 包含独立客户端与会话信息，始终禁止缓存。

部分新版官方 bundle 将动态分块的 public path 固定为 `/assets/`，不会使用页面注入的 `<base>`。网关为经过认证的请求提供同一 ASAR `webview/assets/` 的根路径兼容路由；路径仍执行解码、反斜杠和点段检查，带内容哈希的文件使用私有长期缓存。

启动中心通过 `/api/storage` 展示安装包来源、程序文件、访问设置、运行信息、日志、上传附件和缓存占用。统计只读取目录和文件元信息，15 秒内复用结果；不进入目录链接，无法完整统计时明确显示已读部分。内存缓存大小是已缓存资源内容的字节数，另显示网关进程总内存，避免将两者混淆。浏览器 HTTP 缓存的目录和大小无法通过网页准确获取，因此不报告虚构数值。

`/api/cache/clear` 只允许主电脑的已授权会话调用。清理取消资源预热、释放资源与统计缓存，并在 `gateway.json` 保存新的缓存标识；新打开的工作区使用新资源网址，现有工作区的旧网址继续有效。配置、附件、原 App 文件和当前任务保留。勾选浏览器清理时返回 `Clear-Site-Data: "cache"`，不清理 cookies 或站点存储；实际执行取决于浏览器与安全上下文，其他设备的缓存不受此请求控制。

仅对明确的安装／进程常量 getter 做快照。动态值、权限、功能开关及带参数的 getter 保留原调用方式，避免因缓存改变官方 UI 行为。未知同步 getter 仍可能阻塞网页，不能承诺所有界面操作只有一次网络往返。

启动中心的“连接诊断”显示传输方式、待处理操作和最近的浏览器等待／网关排队／App 转交耗时。主电脑可查看所有网页连接的数值；其他设备仅可查看自己的会话。浏览器控制台的 `window.__C2W_METRICS__` 可查看本页往返耗时和同步调用次数。这些数值不包含聊天正文，也不能把模型推理时间当成网络时间。

`npm run test:browser` 以本机 TCP 代理在两个方向各增加 100 毫秒延迟，对比 20 条有序消息的 WebSocket、HTTP 合并发送和逐条 HTTP 基线，并检查双向压缩。测试数据可高度压缩；结果不能视作真实 VPN 或任意聊天的速度承诺。

## Windows 生命周期

普通 `Start-Process` 和 Node 的 `detached` 不保证脱离调用方的 Job Object。启动入口通过 WMI 创建后台进程，并用互斥锁合并并发启动；不安装服务或计划任务。

App 正在运行而接口未开启时，启动器只提示用户保存并退出，不强制结束进程。停止网关只移除本网关的监听和端口，不关闭 App。

默认运行目录为 `.codex2web/`；测试可用 `CODEX2WEB_DATA_DIR` 指定隔离目录。

## 检查与测试

- `npm test`：无需 App 的归档、数据传输、认证、管理与进程检测检查。
- `npm run test:browser`：使用已安装 Chrome／Edge 和受控接口验证消息、App Host／Git 端口、初始化竞态及清理。
- `npm run test:windows`：需要已安装 App；让一次性启动器进入退出即清理子进程的 Job，确认网关独立存活。使用独立调试端口，不接入正在使用的 App。
- `npm run doctor`：只读检查本机安装包结构，不代表完整功能已兼容。

测试归档生成器只存在于 `test/helpers/asar-fixture.mjs`，不参与生产运行。临时文件位于 Git 已忽略的 `work/`，正常测试结束后会清理。

## 认证与边界

HTTP 请求检查 Host、Origin、会话和 CSRF。其他设备须使用访问密码；只有主电脑能管理密码、启动 App 和停止网关。CDP 仅连接本机回环地址。网页不能提交任意 JavaScript，只能使用适配层允许的调用。

首次连接及续连都校验 Host、Origin、会话、CSRF、客户端归属和入口。接替仍存活的 WebSocket 还需出示原页面的恢复密钥。网关先切换当前连接，再报告最后受理的请求号，旧连接迟到的数据会被忽略。下行补收完成后，浏览器校验恢复密钥和受理编号范围。编号超过受理边界的在途请求按原顺序放回队首，保留原编号、载荷和 Promise。边界内的请求继续等待原回执。待发和待回执的请求共用 16 MiB 上行预算，收到回执后释放载荷。若受理边界或客户端身份不一致，页面会重建。

共享需在主电脑勾选授权并配置密码；开启后通过双栈监听所有网卡，关闭后恢复只监听 `127.0.0.1`。Host 白名单随网卡变化更新，不按 IPv4 网段筛选，支持启动网关后再连接 VPN。地址列表不包含回环地址或浏览器无法直接打开的 IPv6 链路本地地址。

可信本机访问不要求额外登录。反向代理若把远程请求表现为本机连接，需要额外认证，不可直接当作已支持的公网方案。

外部 TCP 代理使用第二个、仅监听 `127.0.0.1` 的 HTTP Server。它与管理员入口共享会话、资源和 App bridge，但所有请求无条件按远程连接处理：不自动创建本机会话，不返回本机 PID，也不能调用本机管理接口。外部监听只接受配置的单一 HTTP／HTTPS Origin；HTTP、WebSocket、Cookie 与 CSRF 使用同一 Origin。HTTPS Origin 的会话 Cookie 带 `Secure`。

独立监听避免了原始 TCP 隧道的本质歧义：公网客户端可以任意伪造 HTTP Host，因此不能根据代理到网关的回环源地址授予本机权限。Sakura Frp 必须转发到独立端口，而不是管理员入口。

移动网页通过官方侧栏按钮的 `aria-label` 判断展开状态，并以“应用导航／App navigation”向上定位完整的 `.app-shell-left-panel`。在宽度不超过 700px 时，官方侧栏进入收起状态会移除整个 ASIDE flex 项，使主内容从保留侧栏列宽改为占满视口；按钮位于 ASIDE 外，始终保留为恢复入口。监听使用可在后台标签页运行的去重定时器，不依赖可能被节流暂停的 `requestAnimationFrame`。所有标记和 CSS 只注入浏览器响应，不进入桌面 App。

网页附件入口在捕获阶段拦截官方“添加文件等内容／Add files”按钮，阻止它向桌面 App 打开原生文件对话框。网页菜单创建普通多文件 input 或带 `webkitdirectory` 的目录 input；现有 change 适配先上传文件并记录 `File → 主机临时路径`，随后用带同一 File 对象的标准 drop 事件进入官方编辑器。这样官方代码继续通过 `getPathForFile()` 取得可供 App Host 使用的本地路径。

宽屏对话宽度复用官方 `--thread-content-responsive-max-width` 变量，因此消息、代码块和 composer 同步变化。适配层按每个聊天工具栏 header 匹配水平位置最近的 transcript；尚无消息时回退到可见编辑器。只有 header 比内容宽至少 56px 时显示按钮，双分栏不会错误使用整个窗口宽度。选择保存在当前 Origin 的 localStorage；“标准”删除变量覆盖，“自动”将变量设为 `100%`，随当前 pane 的可用宽度伸缩。

兼容层在官方脚本执行前补齐 `URL.parse()` 与 `URL.canParse()`：前者使用 `new URL()` 并在无效输入时返回 `null`，后者返回布尔值。App 26.1120 的 Markdown 文件 mention 会直接调用 `URL.parse()`，而 Android WebView Chromium 114 尚未实现该静态方法；只在缺失时定义，不覆盖新浏览器原生实现。

同一旧 WebView 禁止主线程通过 `new WebAssembly.Module()` 同步编译或通过 `new WebAssembly.Instance()` 同步实例化超过 4 KiB 的模块。网关从官方 `416112.*.js` 只读提取内嵌语法高亮 WASM，校验 magic 与大小后通过认证 GET 端点提供；兼容层在页面启动时用 `WebAssembly.compile()` 与 `WebAssembly.instantiate()` 异步预编译、预实例化。模块构造只对字节完全一致的请求返回预编译模块；实例构造只对同一模块返回预实例化对象，并把两个字符分类代理绑定到官方传入的真实回调。准备期间点击工作区文件会短暂等待并自动重放；新浏览器或其他 WASM 模块仍使用原生构造器。官方 ASAR 和磁盘资源不修改。

侧边聊天不是 Electron preload 事件，而是每个 renderer 内独立的官方 `ThreadPanel` RouteScope 状态。`side-chat-sync.js` 从可见 React 树取得当前 RouteScope，使用官方 tab controller 观察并恢复 `side-conversation` 与 `work-side-conversation`。桌面 agent 和网页分别把白名单描述符交给网关；网关按父会话保留最多 64 份内存状态并广播给其他已认证客户端。状态包含会话标识、标题、临时／持久属性及 durable route，不包含消息正文，也不写入磁盘。

浏览器提交的侧聊状态经过深度、节点数、数组、字符串、对象键和总字节限制后才允许驱动桌面 renderer。接收端只在当前 RouteScope 与父会话键完全一致时应用；否则排队到对应会话出现。官方模块或 React 结构不兼容时适配器保持停用，不影响基础 bridge。

最近主会话复用侧聊适配器已取得的官方 RouteScope。每次绑定到 `local-thread` 或 `chatgpt-thread` 时，将 `routeKind / conversationId / routeConversationId / clientThreadId / hostId / pathname / routeTemplate / search` 交给网关；服务端重新校验后按顺序写入 `recent-conversation.json`。该记录全局共享，不依赖短期登录 session。新网页只在当前 scope 没有主会话时恢复：遍历官方 `data-interactive-row-button=true` 会话行，从 React fiber 的 `conversationId` 或 `data-app-action-sidebar-thread-id` 精确匹配保存 ID，再调用该按钮原生 `click()`；侧栏数据尚未出现时最多等待 15 秒。记录无效、精确 ID 行不可用或页面已经位于某个会话时不导航，也不按标题回退。

触屏焦点保护在官方模块执行前安装。它识别官方主 composer 的语义属性，并覆盖标准的文字／搜索输入、textarea 与 textbox contenteditable；文件、复选、普通按钮和 range 不进入规则。保护在 `(pointer: coarse) and (hover: none)` 时生效，并以“窄屏且 `maxTouchPoints > 0`”兼容媒体查询不完整的移动浏览器。路由／侧栏操作和文字输入控件重新挂载会短暂屏蔽程序化 `focus()`；composer 内没有 navigation target、使用官方 primary token 的发送／停止按钮在 `pointerdown` 清空触摸放行窗口并屏蔽 4 秒回焦，但把失焦推迟到 `click` 完整传播后的下一任务，避免键盘收起导致按钮位移、吞掉第一次点击。直接触摸输入区域或键盘输入会重新建立显式意图窗口并放行。捕获阶段的 `focusin` 只作为未经过 DOM `focus()` 的后备清理。

移动 composer 收起层只操作官方稳定语义边界：隐藏 `[data-codex-composer-root][data-composer-placement=thread]`，在同一 footer 流中插入胶囊，并在所属 `[data-mcp-app-scroll-host]` 上降低 `--thread-scroll-*-padding-bottom`。编辑器 DOM 没有卸载，草稿和附件状态仍由官方实例持有。手势必须从主 editor 开始、位于其滚动顶部、以向下为主并在 1.4 秒内超过 52px；横向、向上、短距离和非折叠文本选择均不触发。

窄屏侧栏适配读取官方 frame 与 sidebar toggle，并定位 `.app-shell-left-panel`。左侧展开时把该 panel 设为 fixed viewport overlay、隐藏内部 `role=separator` resize handle，并在 body 注入独立关闭按钮调用原 toggle，因此不会留下不可点击的 resizer 覆盖层。左面板内 `data-interactive-row-button=true` 的会话条目、主“新聊天”和项目内“开始新聊天”会在 click 完整传播后的下一任务调用原 toggle；项目行、设置、菜单和会话操作按钮不匹配。右侧实际是会话 ThreadPanel：适配把可见且不在 `aria-hidden=true` 祖先内的 `aside[data-app-shell-focus-area=right-panel]` 固定到官方 header 下方并覆盖至 viewport 右边缘，同时从内部 tabpanel 反向定位仍保留桌面宽度的全高 absolute 内容层，将它同步扩展为 100%；含 URL 搜索输入且具有大于 80px 顶部 padding 的首个 column flex 祖先被标记为“新标签页”空状态，在窄屏下把顶部 padding 收紧到 header 高度加 12px。窄屏标题栏按原生 `data-app-shell-tab-strip-controller="right"` 定位滚动区。标签覆盖层的起点取同一标题栏内可见起始按钮的末端加 4px。外层裁切区和内部两层绝对定位容器共享可用宽度，末端控件使用原生占位。选中项或滚动区宽度变化时，仅调整该滚动区的横向位置。已标记的主 thread layout 即使被适配层临时设为 `display:none` 也会继续作为当前布局保留，避免下一轮同步因找不到它而反复增删 underlay 标记。顶部 header 继续沿用官方自身定位，因此不会把 header 内带 `h-full` 的外层 focus-area 容器改成相对 viewport 的整屏遮罩。适配不点击官方 `[data-app-shell-workspace-layout-toggle=right-panel]`，从而避免面板关闭时 full／split 状态竞争。窄屏下顶部 110px 内语义为 Back／Forward／New chat 的三个图标始终标记隐藏；Edit 只在右侧全屏覆盖时隐藏。官方 right-panel full toggle 在右侧打开时固定为 32px、隐藏非 SVG 子节点但保留 aria-label。离开 700px 媒体条件后移除所有冗余控件标记，官方 DOM 不卸载。

更多限制见 [compatibility.md](compatibility.md)。
