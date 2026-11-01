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
- **One launcher**: double-click the script, then connect the app, set an access password, and stop the gateway from the web page.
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
启动 Codex2Web.cmd
```

The launch center opens at `http://127.0.0.1:4237` by default. The launcher and management UI currently use Chinese labels.

### 3. Connect according to the displayed state

| App state | What to do |
| --- | --- |
| App is not running | Click **启动并连接** (Start and connect); the gateway opens your installed app |
| App is running without the web connection enabled | Wait for tasks to finish, save your work, and fully quit the app. Keep the web page open, then click **启动并连接** |
| App is connected | Click **打开工作区** (Open workspace), then choose an existing chat in the sidebar |

**You can start the gateway while the app is already running.** The first connection may require restarting the app because its local interface must be enabled at launch. The gateway never forces it to quit.

Later, reopening the gateway is enough while the app's interface remains enabled. Clicking **停止网关** (Stop gateway) does not stop tasks in the app.

### 4. Connect another device

1. On the host launch center, find **其他设备访问** (Other device access) and set a password of at least 10 characters.
2. Click **设置密码并开启** (Set password and enable), or **开启设备访问** if a password is already configured.
3. Open one of the displayed host addresses in the other device's browser and enter the password.

Use the same network for direct access, or connect your VPN first when elsewhere. If Windows Firewall blocks access, configure it for your own network; the project does not change firewall rules automatically.

**Do not expose the gateway or the app's debugging port directly to the public internet.** The gateway uses HTTP by default; remote access should use a trusted VPN. Reverse proxies require additional authentication design; there is no one-click proxy setup.

## Project comparison

The projects below are [0xcaff/codex-web](https://github.com/0xcaff/codex-web) and [RyensX/OpenCodex](https://github.com/RyensX/OpenCodex). This compares their documented approaches, not performance benchmarks.

| Dimension | **Codex2Web** | codex-web | OpenCodex |
| --- | --- | --- | --- |
| Backend | The locally running desktop app | An Electron-like environment with a CLI / app-server backend | A separately launched hidden official runtime |
| Official resources | **Read from the installed app; no full runtime copy** | Download a selected version, unpack it, and apply patches | Extract local app resources into an adapted runtime cache |
| Upstream updates | Rediscover local resources on reconnect; API changes may need maintenance | Port patches and rebuild | Scan and rebuild the cache; adaptation rules may need maintenance |
| Entry point | **One CMD file and web management** | Command-line / Nix workflows | Graphical launcher and command line |
| Best fit | Windows users accessing their existing app with fewer extra copies | CLI users with centralized deployments | Users looking for more web enhancements |

Sources: [codex-web architecture](https://github.com/0xcaff/codex-web/blob/main/ARCHITECTURE.md), [upgrade process](https://github.com/0xcaff/codex-web/blob/main/UPGRADING.md), and [OpenCodex runtime design](https://github.com/RyensX/OpenCodex/blob/main/docs/OFFICIAL_RUNTIME_OPTIMIZATION.md).

Codex2Web prioritizes **fewer dependencies, fewer copies, and a direct connection to the existing app**. “Lightweight” describes the added gateway code and runtime files: the original app and Node.js are still required, and browser caches, uploads, and the running gateway still use resources. No unmeasured speed or memory advantage is claimed.

## How it works and compatibility

The gateway reads official interface resources from the local app, forwards browser actions through a local connection, and relays app messages back to the browser. It neither starts a second official backend nor modifies the installation.

**Following interface updates is not the same as automatic feature compatibility.** Styling and wording changes usually need no gateway changes; internal APIs, messages, and desktop-only capabilities may need adapter updates.

<details>
<summary>Current validation and limits</summary>

- Tested on Windows 11 with Codex App `26.1027.51404`: interface loading, projects / existing chats, live progress, and page reload.
- Checked opening and closing model, reasoning, permission, attachment-entry, chat-action, and top-bar menus. This does not verify every menu action's submitted result.
- Automated tests also cover messages, App Host / Git ports, authentication, and launcher lifecycle.
- Native file dialogs, complex previews, picture-in-picture, browser tools, and document / spreadsheet / presentation features have not received complete validation.
- An app renderer reload without a debugging-connection disconnect may require restarting the gateway.

See [compatibility notes](docs/compatibility.md) for technical details (Chinese).

</details>

## Local data and development

Runtime data lives under the Git-ignored `.codex2web/`: access settings and password hash, diagnostics, and browser uploads in `attachments/`. The access password is not stored in plaintext. Keep runtime directories, logs, and attachments private.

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
