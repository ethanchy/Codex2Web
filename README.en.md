<div align="center">

<img src="docs/assets/overview-en.svg" alt="Codex2Web connects the Windows Codex app to browsers on other devices" width="920">

**Keep using your desktop Codex from a browser.**

[简体中文](README.md) · English

[Quick start](#quick-start) · [Comparison](#project-comparison) · [Compatibility](docs/compatibility.md)

</div>

## What is Codex2Web?

Codex2Web is a lightweight local web gateway for the **Codex desktop app installed on Windows**. Open existing chats and follow task progress from a phone, tablet, or another computer.

Tasks keep running on the host PC. You reuse the app's sign-in, projects, and chats. The browser loads official interface resources instead of continuously streaming your entire desktop.

- **No second runtime copy**: reuse the installed app without extracting another official runtime or modifying the installation.
- **Independent launchers**: start the gateway and ChatGPT separately, or open the app from the launch center.
- **A browser on other devices**: connect on the same network, or use your own VPN remotely.

> **The Windows Codex desktop app is required.** Codex2Web does not include Codex itself. This is an early release; complex desktop features still need individual verification.

## Who is it for?

Windows Codex users who want to follow tasks and access existing projects and chats from an Android phone, tablet, or another PC, particularly without creating another copy of the official runtime.

The host PC, Codex app, and gateway must stay running. **Windows is the supported host platform. No cloud hosting or public relay service is included.**

## Quick start

### 1. Prepare the host PC

| Requirement | Details |
| --- | --- |
| Windows 11 | The platform tested so far |
| Codex desktop app | Installed, with its existing sign-in / model configuration ready |
| [Node.js](https://nodejs.org/en/download) | Version 22 or later; 24 recommended |

**No separate Codex CLI installation and no `npm install` are needed.** The gateway has no third-party npm dependencies.

### 2. Open the launch center

Choose **Code → Download ZIP**, extract the repository to a normal folder, and double-click:

```text
start-codex2web-9339.cmd
```

The launch center opens at `http://127.0.0.1:4237`. The `9339` in the filename is the local debugging port for the desktop app, not the web port. Keep the gateway launcher next to the `scripts/` directory.

To start the Windows Store version of ChatGPT separately, double-click [outputs/start-chatgpt-9339.cmd](outputs/start-chatgpt-9339.cmd). This launcher finds the current user's installed `OpenAI.Codex` package each time. It starts only ChatGPT and does not require Windhawk. You can start the gateway before or after the app. If ChatGPT is already running without the port, save your work and fully quit before using this launcher. Run `.\outputs\start-chatgpt-9339.cmd --check` to check the status without starting the app.

**Optional ChatGPT shortcut:** On each PC running the desktop app, run this command from the repository root:

```powershell
.\outputs\start-chatgpt-9339.cmd --shortcut
```

Copy the generated `outputs\ChatGPT (9339).lnk` to your desktop. This command starts neither the app nor the gateway. The shortcut points to the local CMD and uses the icon from the installed ChatGPT executable, so generate it on each PC rather than sharing the link file. If the icon disappears after an app update, rerun the command and replace the desktop copy. A shortcut with a different target or existing arguments will not be overwritten.

### 3. Connect according to the displayed state

| App state | What to do |
| --- | --- |
| App is not running | Click **启动并连接** (Start and connect); the gateway opens your installed app |
| App is running without the web connection enabled | Wait for tasks to finish, save your work, and fully quit the app. Keep the web page open, then click **启动并连接** |
| App is connected | Click **打开工作区** (Open workspace) to open a new tab, then choose an existing chat; the launch center stays open |

The first connection may require restarting the app because its web connection must be enabled at launch. The gateway never forces it to quit.

Use the top-right controls to switch 简体中文 / English, light / dark / system appearance, and theme color. The first visit uses English unless the browser reports Simplified Chinese. Each browser remembers its own choices.

Later, reopening the gateway is enough while the app's interface remains enabled. Use the launch center to manage the password and device access. Clicking **停止网关** (Stop gateway) leaves app tasks running.

### 4. Connect another device

Access is local-only by default. To connect a phone, tablet, or another PC:

1. On the **host PC**, find **其他设备访问** (Other device access) in the launch center and set a password of at least 10 characters.
2. Check the network-access authorization, then click **设置密码并开启** (Set password and enable). With an existing password, leave the field empty and click **开启设备访问**.
3. On the same network, choose a displayed Wi-Fi / Ethernet address. When elsewhere, connect both devices to your VPN and choose the VPN address.
4. Open that address in the other device's browser and enter the password. Do not use that device's own `127.0.0.1`.

Addresses update automatically, including `100.*` VPN addresses and usable IPv6 addresses; connecting a VPN later requires no gateway restart. The password and sharing state are saved. Click **关闭设备访问** (Disable device access) to stop sharing. To change the password, disable sharing, enter a new password, and authorize access again.

Remote speed depends on the host upload and VPN path. The official Codex UI stays unchanged.

If access fails, check both devices' network / VPN and the host firewall; the project does not change firewall rules. If the gateway disconnects, reopen the launcher on the host and click **重新检测** (Check again). See **连接与诊断** (Connection diagnostics) for further clues.

**Do not expose the administrator entry or the app's debugging port directly to the public internet.** The gateway uses HTTP by default; prefer a trusted VPN for remote access. Raw TCP tunnels should use the dedicated external-proxy entry below.

### 5. Sakura Frp / external TCP proxies

The launch center's **External proxy / FRP** section creates a dedicated loopback listener, `127.0.0.1:4240` by default. It always treats connections as remote, requires the Codex2Web access password, and cannot perform host-only administration such as launching the app, changing passwords, or stopping the gateway.

1. Configure a Codex2Web access password.
2. Enter the exact public URL opened by the browser, such as `https://node-or-domain:remote-port`.
3. Choose an unused dedicated local port and enable the external proxy.
4. Change the Sakura Frp local target to the displayed address, for example `127.0.0.1:4240`; **do not keep forwarding to `4237`**.
5. Also enable HTTPS, access authentication / TOTP, and suitable IP restrictions in Sakura Frp.

The public protocol, host, and port must exactly match the browser address bar or Host, Origin, and WebSocket validation will reject the connection. This feature opens no public port by itself; only the local frpc process reaches the dedicated loopback entry.

### Mobile sidebar

At viewport widths up to 700px, the official **Hide sidebar** button collapses both the projects / chats sidebar and the leftmost application navigation rail. Opening the left navigation turns it into a viewport-sized overlay, disables its resize handle, and adds a close button at the top right. Selecting an existing conversation or **New chat** closes it only after the official navigation click has completed. The narrow main-conversation titlebar always hides the unused Back, Forward, and New chat icons. Opening the right tabs / files panel leaves the official full / split state unchanged, expands both the actual panel and its inner content layer to the viewport's right edge, and reduces the desktop-sized top spacing in the **New tab** search view while the header keeps its official positioning. Tabs begin 4px after the leading controls and fill the space before the trailing controls. The strip scrolls horizontally when needed and brings the selected tab into view after a selection or width change. The official full-view control is compacted to an icon button. When a panel with an active tab is collapsed, its official `aria-hidden` state immediately releases the viewport overlay and conversation underlay instead of oscillating around still-mounted tab content. Desktop widths and the official desktop app are unaffected.

### Mobile background recovery

After a disconnect the gateway retains the page’s native ports for ten minutes. The page catches up on streamed replies and results for WebSocket requests the gateway accepted. Requests the gateway confirms it never received are submitted in order with their original IDs. This preserves drafts and scroll position. The workspace starts fresh if the browser discards the document, the client expires, or the records needed for recovery are incomplete. The launch center reports the page load reason and number of messages recovered.

### Touch input focus

In touch browsers, initial load, conversation switching / creation, sidebar expansion, and tapping Send no longer focus text-entry controls automatically. Pressing the primary Send button blocks the later official refocus immediately but delays blur until the current click and send handler have completed, so the first tap still sends. Directly touching any input still focuses it. External-keyboard intent, mouse devices, and the official desktop app remain unchanged. Narrow mobile browsers that report touch points are covered even when their pointer media query is incomplete.

### On-screen keyboard

The workspace first asks the browser to resize the layout. If the focused touch composer is still obscured, it uses the visible viewport and available keyboard bounds to limit workspace height until dismissal. It skips pinch zoom and does not add a second offset when native resizing or panning already keeps the composer visible. A browser reporting neither a viewport change nor keyboard geometry cannot be compensated reliably.

### Collapsible touch composer

Swipe down by roughly 52px from the main chat input to collapse the full composer into a flat bottom capsule and release more height for the conversation. Drafts, attachments, and the official editor instance remain mounted. Tap the capsule to restore the composer without opening the keyboard automatically. The collapsed preference follows in-page conversation changes until it is explicitly expanded; mouse devices and the official desktop app are unchanged.

### Browser attachments

Codex2Web handles the workspace add button and offers **Choose files** and **Choose folder**. The picker belongs to the current browser device: a phone selects phone files, and another computer selects files from that computer, rather than opening the host desktop app's native dialog.

Selected content is uploaded to `.codex2web/attachments/` on the host and then passed to the official editor as a local temporary path. Folder selection uploads the file collection returned by the browser; availability and folder-picking behavior depend on browser directory-picker support. Uploaded attachments are not removed by **Clear cache**.

### PDF, Word, PowerPoint, Excel and CSV previews

Select a PDF, DOCX, PPTX, XLSX or CSV in Files to use the installed app's viewer.

- Documents under 1 MiB keep their existing transport. Larger recognized replies use authenticated binary HTTP transfers on the same gateway instead of placing the entire document on the chat stream.
- Supported local PDF viewers request byte ranges as needed. Scrolling, searching or large images may still require the entire PDF. DOCX, PPTX, XLSX and CSV use full transfers. The host still reads the document locally, subject to the existing file permissions and preview size limit.
- For local CSV files select **只读表格** to view 80 records per page. It preserves leading zeros, empty fields, quoted commas and embedded newlines, and never evaluates formulas. Supports UTF-8, BOM-marked UTF-16, GB18030/GBK and Excel's `sep=` declaration.
- If local XLSX cells are unreadable, select **只读表格** to page through the raw values by sheet. This view never edits the file or evaluates formulas. It omits styles, merges and charts. Dates may appear as serial numbers and formulas show only cached results.
- Snapshots are memory-only. If a document expires after inactivity, eviction or a gateway restart, close and reopen its file tab. No extra public port or document converter is required.

### Wide-screen conversation width

When the viewport is at least 900px wide and the current pane is meaningfully wider than its conversation column, a width control appears in the chat toolbar. It opens a slider plus Narrow / Standard / Wide / Auto presets that adjust the shared width used by messages, code blocks, and the composer. The range is bounded by the current pane, up to 1600px.

The choice is stored in the current browser. **Standard** removes the override and restores the official responsive width, while **Auto** continuously fills the available width of the current pane. Split views are evaluated per pane; mobile layouts and the official desktop app are unchanged.

### Side-chat synchronization

When the desktop App and a browser show the same parent conversation, temporary local side chats, durable side chats, and ChatGPT workspace side chats synchronize their open, closed, and active state. If the other renderer is on a different conversation, the gateway retains the state in memory and applies it when that parent conversation is opened.

### Recent conversation resume

When the desktop App or any browser client enters a main conversation, the gateway persistently stores that global most-recent route. Refreshing, signing in again, or opening the workspace from another device resumes it by matching the official sidebar row by conversationId and invoking its native navigation action when the page would otherwise start at Home / New chat. With simultaneous devices, the latest main-conversation navigation wins. Invalid, missing, or currently unavailable rows are never guessed by title and leave the official initial page unchanged.

Synchronization carries parent/child conversation identifiers, titles, and the official layout metadata needed to restore the tab; it does not copy message bodies. Messages continue through the official App transport. This adapter reuses the current official `ThreadPanel` runtime API. If an App update changes that API, side-chat synchronization stops safely while ordinary chat remains available, and no App file is modified.

## Project comparison

The projects below are [0xcaff/codex-web](https://github.com/0xcaff/codex-web) and [RyensX/OpenCodex](https://github.com/RyensX/OpenCodex). This compares their documented approaches, not performance benchmarks.

| Dimension | **Codex2Web** | codex-web | OpenCodex |
| --- | --- | --- | --- |
| Backend | The locally running desktop app | An Electron-like environment with a CLI / app-server backend | A separately launched hidden official runtime |
| Official resources | **Read from the installed app; no full runtime copy** | Download a selected version, unpack it, and apply patches | Extract local app resources into an adapted runtime cache |
| Upstream updates | Rediscover local resources on reconnect; API changes may need maintenance | Port patches and rebuild | Scan and rebuild the cache; adaptation rules may need maintenance |
| Entry point | **Two independent CMD files and web management** | Command-line / Nix workflows | Graphical launcher and command line |
| Best fit | Windows users accessing their existing app with fewer extra copies | CLI users with centralized deployments | Users looking for more web enhancements |

Sources: [codex-web architecture](https://github.com/0xcaff/codex-web/blob/main/ARCHITECTURE.md), [upgrade process](https://github.com/0xcaff/codex-web/blob/main/UPGRADING.md), and [OpenCodex runtime design](https://github.com/RyensX/OpenCodex/blob/main/docs/OFFICIAL_RUNTIME_OPTIMIZATION.md).

Codex2Web prioritizes **fewer dependencies, fewer copies, and a direct connection to the existing app**. “Lightweight” describes the gateway's own code and runtime files: the original app and Node.js are still required, and browser caches, uploads, and the running gateway still use resources. No unmeasured speed or memory advantage is claimed.

## How it works and compatibility

The gateway reads official interface resources from the local app, forwards browser actions through a local connection, and relays app messages back to the browser. It neither starts a second official backend nor modifies the installation.

**Following interface updates is not the same as automatic feature compatibility.** Styling and wording changes usually need no gateway changes; internal APIs, messages, and desktop-only capabilities may need adapter updates.

<details>
<summary>Current validation and limits</summary>

- Tested on Windows 11 with Codex App `26.1027.51404`: interface loading, projects / existing chats, live progress, and page reload.
- On AppX `26.1120.6357.0` (internal version `26.1120.50957`), validated the newer dynamic assets, App Server manager, App Host / Git ports, and initial page startup; complete write operations remain subject to the limits below.
- Checked opening and closing model, reasoning, permission, attachment-entry, chat-action, and top-bar menus. This does not verify every menu action's submitted result.
- Automated tests also cover messages, App Host / Git ports, authentication, and launcher lifecycle.
- Native file dialogs, complex previews, picture-in-picture, browser tools, and document / spreadsheet / presentation features have not received complete validation.
- An app renderer reload without a debugging-connection disconnect may require restarting the gateway.

See [compatibility notes](docs/compatibility.md) for technical details (Chinese).

</details>

## Files and cache cleanup

The launch center's **文件与缓存** (Files and cache) shows locations, sizes, and buttons to copy paths. The runtime directory defaults to `.codex2web/` inside the repository; the page shows the host's actual paths.

| Content | Location and purpose |
| --- | --- |
| Official interface resources | Read from the installed Codex `app.asar`; no full runtime copy |
| Access settings | `settings.json`: sharing settings and password hash, never the plaintext password |
| Runtime information and logs | `gateway.json`, `gateway.log`, `stdout.log`, etc.: gateway state and connection records |
| Browser uploads | `attachments/`: files that chats may still be using |
| Gateway resource cache | Host memory; released when the gateway stops, not written to disk |
| Browser download cache | Managed by the current device's browser; web pages cannot read its exact directory or size |

Click **清理缓存** (Clear cache) to release gateway resource cache. You can also request that the current browser clear this site's download cache, if supported. Access settings, uploads, and original Codex files are preserved. Clear other devices' browser caches in their respective browsers; resources are cached again as needed.

Keep runtime directories, logs, and attachments private. The original sign-in and chat history remain managed by the Codex app; the gateway does not save another copy.

## Development and feedback

The repository does not include official app packages, your sign-in details, or chat history.

```powershell
git clone https://github.com/singularity2000/Codex2Web.git
cd Codex2Web
npm test
npm run doctor
```

`npm run test:browser` validates the bridge with an installed browser. `npm run test:windows` requires Windows and an installed app to validate launcher lifecycle. Both use isolated directories and debugging ports. See the [architecture notes](docs/architecture.md) for development details (Chinese).

Report issues with your OS, Node.js, and app versions, reproduction steps, and redacted errors on [Issues](https://github.com/singularity2000/Codex2Web/issues).

## License

The gateway, launcher, and adapters are licensed under **[AGPL-3.0-only](LICENSE)**. Modified versions provided as network services must make the corresponding source available as required by the license.

This is an independent community project, not affiliated with OpenAI. The official app and interface resources are not redistributed here and remain the property of their respective rights holders. See [NOTICE](NOTICE.md).
