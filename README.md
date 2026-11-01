<div align="center">

<img src="docs/assets/overview-zh.svg" alt="Codex2Web：在浏览器里访问 Windows 上的 Codex App" width="920">

**在浏览器里，继续使用电脑上的 Codex。**

简体中文 · [English](README.en.md)

[快速开始](#快速开始) · [项目对比](#与同类项目的区别) · [兼容性](docs/compatibility.md)

</div>

## 这是什么？

Codex2Web 是一个轻量的本地网页网关。它把 **Windows 上已安装的 Codex 桌面 App** 接到浏览器，让你用手机、平板或另一台电脑查看现有聊天和任务进展。

任务仍在主电脑执行，登录、项目和聊天沿用原来的 App。浏览器直接加载官方界面资源，不需要持续传输整台电脑的画面。

- **少一份运行时**：直接使用已安装的 App，不复制另一套官方运行时，不修改安装包。
- **一个启动入口**：双击脚本，在网页里完成连接、设置密码和停止网关。
- **其他设备只需浏览器**：同一网络直接访问；异地通过你自己的 VPN 连接。

> **需要 Windows 版 Codex 桌面 App。** Codex2Web 不包含 Codex 本身。当前是早期版本，复杂桌面能力仍需逐项验证。

## 适合谁？

适合已经在 Windows 上使用 Codex，希望从安卓手机、平板或另一台电脑查看任务进展、访问现有项目和聊天的用户，尤其适合不想为了网页访问再复制一套官方运行时的人。

主电脑、Codex App 和网关需要保持运行。**目前支持 Windows 主机，不提供云端托管或公网中继服务。**

## 快速开始

### 1. 准备主电脑

| 要求 | 说明 |
| --- | --- |
| Windows 11 | 当前已实际验收的平台 |
| Codex 桌面 App | 已安装，并完成原来的登录／模型配置 |
| [Node.js](https://nodejs.org/en/download) | 22 或以上，推荐 24 |

**不需要单独安装 Codex CLI，也不需要运行 `npm install`。** 网关没有第三方 npm 依赖。

### 2. 打开启动中心

在本仓库点击 **Code → Download ZIP**，解压到普通文件夹，然后双击：

```text
启动 Codex2Web.cmd
```

浏览器会打开启动中心，默认地址为 `http://127.0.0.1:4237`。

### 3. 按页面状态连接 App

| 页面状态 | 操作 |
| --- | --- |
| App 未运行 | 点击 **启动并连接**，让网关打开原来的 App |
| App 正在运行，但尚未开启网页连接 | 等任务结束，保存工作并完全退出 App；保留网页，再点 **启动并连接** |
| App 已连接 | 点击 **打开工作区**，在侧边栏选择现有聊天 |

**网关可以在 App 正在运行时启动。** 首次连接需要重开的是 App，因为连接接口必须在 App 启动时开启。网关不会强制退出 App。

以后只要 App 的接口仍然开启，重开网关即可连接。在启动页面点击 **停止网关**，不会停止 App 中的任务。

### 4. 从其他设备访问

1. 在主电脑启动中心的 **其他设备访问** 区域，设置至少 10 个字符的密码。
2. 点击 **设置密码并开启**；已有密码时，点击 **开启设备访问**。
3. 在其他设备浏览器打开页面列出的主电脑地址，输入访问密码。

同一网络可直接访问；异地先连接你的 VPN。防火墙若阻止访问，需要由你按自己的网络环境配置，项目不会自动修改防火墙。

**不要直接向公网开放网关或 App 的调试端口。** 网关默认使用 HTTP，异地访问应走可信 VPN。反向代理需要额外设计认证，当前没有一键配置。

## 与同类项目的区别

以下比较的是 [0xcaff/codex-web](https://github.com/0xcaff/codex-web) 和 [RyensX/OpenCodex](https://github.com/RyensX/OpenCodex)，依据其公开实现路线，不代表性能测评。

| 维度 | **Codex2Web** | codex-web | OpenCodex |
| --- | --- | --- | --- |
| 后端 | 正在运行的本机 App | 模拟 Electron 环境，连接 CLI／app-server | 单独启动隐藏的官方运行时 |
| 官方资源 | **只读本机 App，不复制完整运行时** | 下载指定版本，解包并打补丁 | 从本机 App 抽取资源，建立运行时缓存并适配 |
| 跟随更新 | 重连时识别本机资源；内部接口变化仍需维护 | 迁移补丁后重新构建 | 扫描并重建缓存；适配规则也可能需要维护 |
| 启动入口 | **一个 CMD，网页管理** | 命令行／Nix 等流程 | 图形启动器及命令行 |
| 更贴近的需求 | Windows 用户访问现有 App，减少额外复制 | 熟悉 CLI 的集中部署用户 | 需要更多网页增强功能的用户 |

依据：[codex-web 架构](https://github.com/0xcaff/codex-web/blob/main/ARCHITECTURE.md)、[升级流程](https://github.com/0xcaff/codex-web/blob/main/UPGRADING.md)、[OpenCodex 运行时说明](https://github.com/RyensX/OpenCodex/blob/main/docs/OFFICIAL_RUNTIME_OPTIMIZATION.md)。

Codex2Web 的取舍是 **少依赖、少复制、直接连接现有 App**。轻量指新增的网关代码和运行时文件：原来的 App 与 Node.js 仍需安装，浏览器缓存、上传文件和网关运行仍会占用资源。这里不承诺未经测量的速度或内存优势。

## 原理与兼容性

网关只读本机 App 的官方网页资源，通过本地连接接口把网页操作转发给 App，再把消息传回浏览器。它不另起一套官方后端，也不修改安装包。

**界面能跟随更新，不代表所有功能自动兼容。** 纯样式和文案更新通常无需改网关；内部消息、接口或桌面专属能力改变时，可能需要适配。

<details>
<summary>当前验证范围与限制</summary>

- 已在 Windows 11、Codex App `26.1027.51404` 上验证界面加载、项目／聊天读取、实时进展和网页刷新。
- 已检查模型、推理强度、权限、附件入口、聊天操作和顶部菜单的展开／关闭；没有据此认定所有菜单操作都已实测。
- 消息、App Host／Git 端口、认证和启动生命周期另有自动化测试。
- 原生文件对话框、复杂预览、画中画、浏览器工具及文档／表格／幻灯片等能力尚未全面验收。
- App 页面自行重载但连接未断时，可能需要重开网关恢复桥接。

详情见 [兼容性说明](docs/compatibility.md)。

</details>

## 本地数据与开发

运行数据保存在 Git 已忽略的 `.codex2web/`：访问设置和密码哈希、诊断日志，以及 `attachments/` 下的网页上传文件。访问密码不以明文保存。请勿手动公开运行目录、日志或附件。

本仓库不包含官方安装包、你的登录信息或聊天历史。

```powershell
git clone https://github.com/singularity2000/Codex2Web.git
cd Codex2Web
npm test
npm run doctor
```

`npm run test:browser` 使用已安装浏览器验收桥接；`npm run test:windows` 需要 Windows 和已安装 App，验收启动生命周期。两者使用隔离目录和调试端口。开发结构见 [架构说明](docs/architecture.md)。

遇到问题请在 [Issues](https://github.com/singularity2000/Codex2Web/issues) 提供系统、Node.js、App 版本、复现步骤和脱敏后的错误信息。

## 许可证

网关、启动器和适配代码采用 **[AGPL-3.0-only](LICENSE)**。修改后通过网络提供服务时，应按许可证提供相应源码。

这是独立社区项目，与 OpenAI 没有隶属关系。官方 App 和界面资源不在本仓库中重新分发，其权利归各自权利人所有。见 [NOTICE](NOTICE.md)。
