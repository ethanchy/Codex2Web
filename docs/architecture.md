# 架构与开发

## 数据路径

```text
浏览器
  ├─ 本机官方界面资源：HTML / CSS / JavaScript
  └─ 浏览器适配层
       ↕ HTTP POST / SSE
     本地 Node.js 网关
       ↕ 回环地址 CDP
     已运行的 Codex renderer
       ↕ 原有 electronBridge / MessagePort
     Codex App
```

前端资源从安装包只读读取，不复制进本项目，不重打包官方 App。网关不执行官方主进程入口，实际操作交给原有 App。

## 主要文件

| 文件 | 职责 |
| --- | --- |
| `src/discovery.mjs` | 安装路径、版本、资源指纹与通道检测 |
| `src/asar.mjs` | 只读访问官方归档 |
| `src/cdp.mjs` | CDP 连接、超时和待处理请求清理 |
| `src/desktop-bridge.mjs` | 选择 App renderer，注入和重建连接 |
| `src/renderer-agent.js` | 调用原有 bridge，转发消息与端口 |
| `src/server.mjs` | 认证、资源服务、客户端隔离、上传、管理接口 |
| `src/app-lifecycle.mjs` | App 状态检测和安全启动 |
| `web/bridge.js` | 网页调用适配、MessagePort 中继和文件输入处理 |
| `scripts/start.ps1` | 唯一 CMD 的后台启动入口 |
| `scripts/independent-process.ps1` | 经 Windows WMI 创建独立隐藏进程 |
| `scripts/run-gateway.ps1` | 工作目录、运行数据目录和启动日志 |

## 消息与端口

官方 preload 使用 `dispatchEvent(new MessageEvent('message', { data }))`，其 `source=null`、`origin=''`；窗口 `postMessage` 的 source 则为同一窗口。适配层接收两者并拒绝其他窗口／iframe 的消息。

App Host 首批回复可能先于 HTTP 连接确认到达。浏览器立即注册端口接收端，待发队列则等待原生连接完成，避免丢失初始化消息或提前发送。端口数据保持顺序，二进制、BigInt 和 undefined 使用可逆编码。

客户端和端口都有独立 ID。关闭网页会清理对应的端口和 Git 请求关联；断线不会自动重放未确认的写操作。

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

可信本机访问不要求额外登录。反向代理若把远程请求表现为本机连接，需要额外认证，不可直接当作已支持的公网方案。

更多限制见 [compatibility.md](compatibility.md)。
