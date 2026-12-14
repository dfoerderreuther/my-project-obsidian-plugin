# My Project Panel

An Obsidian plugin that connects your notes to customer/consulting project folders and launches Claude Code with the right scope and context.

Each project folder holds a `_PROJECT.md` describing the project (title, links, and the external folders you read from and write to). The plugin reads it to give you a side panel that ties everything together — notes, external files, links — and to configure and open Claude Code scoped to that project.

## Installation TL;DR

The macOS installer targets macOS 12+ on Apple silicon and Intel. It installs or reuses Obsidian, installs Terminal and My Project Panel, and asks before enabling the plugins. Assistant CLIs are optional and are not installed.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/dfoerderreuther/my-project-obsidian-plugin/main/install.sh)"
```

**Availability:** this command downloads the published `main` branch. Local changes, including empty-folder support, require separate publication before they are available through this URL. Clean-Mac and GUI activation validation remains pending. See [installation details](#macos-installer) for vault selection, prerequisites, and activation steps.

## What it does

- **Links notes and external folders.** A project's Obsidian notes folder sits alongside its external "files" folders (e.g. a synced cloud drive). Both are browsable from one panel.
- **Sets Claude Code's scope.** On save it writes a `.claude/settings.json` next to `_PROJECT.md` that grants edit/write permission to the project folder and your writable paths, marks read-only references, and denies dangerous shell commands.
- **Gives Claude Code context.** It also writes a `CLAUDE.md` (in a managed block) telling Claude where things go: Markdown/notes → the Obsidian notes folder; documents and other files → the first writable files folder.
- **Opens Claude Code with one click**, in an integrated terminal already `cd`-ed into the project directory, running `claude --permission-mode auto`. A plain terminal button per folder is available too.
- **Offers two Copilot interfaces.** **Copilot CLI** opens the existing terminal interface. **Copilot** opens a native chat tab backed by the local CLI over [ACP](https://agentclientprotocol.com/), with streamed Markdown responses and tool approval controls.

### Panel features

- Project switcher (all `_PROJECT.md` in the vault, by title).
- Horizontal tabs: **Notes**, **Links**, and **Files**. Files contains a vertical list of external shares (writable first, read-only last, each marked R/W/RW), with the first selected initially and its folder contents below. Share selection is preserved across reloads.
- Native Obsidian file tree per folder; `.md` opens in Obsidian, other files open in their default app.
- Per-folder **Finder** and **Terminal** buttons.
- Create notes (date-prefixed) and add/remove links inline.
- Right-click any file/folder/link: Open, Copy path/name/URL.
- Auto-reload when files change (watches the notes folder and every external path).
- Create/edit a project by right-clicking any folder in Obsidian's file explorer.

### Plugin settings

Open **Settings → My Project Panel** to independently enable or hide **Claude Code**, **Copilot CLI**, and **Copilot**. All launchers default to on. Each has its own parameter field. Existing Copilot settings remain assigned to **Copilot CLI**, including saved parameters and its enabled/disabled state.

Parameters default to `--permission-mode auto` for Claude Code and `--yolo` for Copilot CLI, preserving the existing terminal launch commands. Native Copilot chat parameters default to empty; `--acp` is supplied automatically. Set **Copilot Parameters** to `--agent felix` to use Felix in native chat. Changes save automatically; chat parameter and environment changes apply when a connection starts, such as after **New chat**.

Parameters are interpreted by the launcher's shell, so only enter trusted arguments. The terminal defaults allow automatic tool execution. Native chat presents permission requests from Copilot; existing CLI permission rules and explicit bypass flags still apply.

**Environment variables** is shared by all three launchers. Enter one `NAME=value` per line. Unquoted and double-quoted values expand `$VARIABLE` and `${VARIABLE}` using the login shell's environment, including variables defined on earlier lines. For example, `COPILOT_HOME="$HOME/.felix/copilot"` works with Copilot parameters `--agent felix`. Single-quoted values and escaped dollar signs remain literal. Command substitution and other shell expressions in this field are not executed. Blank lines and lines beginning with `#` are ignored. Invalid entries prevent launch and show an error. Plain folder terminals are unchanged.

These settings are stored in plain text in `.obsidian/plugins/my-project-panel/data.json`, which may be synced with your vault. Avoid storing secrets here.

### Native Copilot chat

The **Sessions** tab shows all local Copilot CLI sessions across project folders in the selected `COPILOT_HOME` (default `~/.copilot`). It reads local session metadata and recent event history without resuming or controlling sessions. Each entry shows its name, project folder, recent activity and available recorded status; missing data is marked **Unavailable**. Recorded turn/session events do not establish whether a process is currently running. The list refreshes every 10 seconds while visible, with a **Refresh sessions** button for immediate updates. Retrieval errors remain visible, and switching back to **Chat** preserves the conversation and draft. Remote sessions and other Copilot homes are excluded.

Click **Copilot** in a project panel to open or focus its chat tab in the lower panel alongside terminal tabs. If no assistant tabs are open, the plugin creates a split below the notes. Each project has a separate conversation. Send with Enter, use Shift+Enter for a new line, and click **Stop** to cancel a turn. Tool activity appears in expandable cards. Permission requests show the choices supplied by Copilot and wait for your decision.

Copilot's structured questions appear as forms with selectable options, multi-select choices, or typed answers. Use **Submit answer**, **Decline**, or **Cancel question** to respond. **Stop**, switching projects, and closing the tab cancel pending questions. Start **New chat** after updating to enable forms on a fresh session; connections to an already-open session must agree on form support. Plain-text questions still accept a typed reply. URL-based question flows are not supported.

The welcome panel shows the project name and context locations, ordered Notes, Write folders, then Read folders. GitHub Copilot uses Notes for new notes and the first Write folder for new documents. Read folders provide reference material. The Files column lists immediate files and subfolders (marked with `/`), with a 150-character preview followed by `... (count)` when shortened. The count includes visible files only, excluding subfolder contents, hidden entries, and temporary Office files. Unreadable folders are identified.

Type **/** to browse Copilot's available commands and skills, including plugin-qualified skill names. Filter by typing, navigate with Up/Down, and accept with Tab or Enter. Escape dismisses suggestions. Accepting a suggestion fills the composer; it does not send the message.

Type **/mcp** to browse configured MCP servers, with their source and enabled/disabled state. Selecting a server fills `/mcp show <name>`; `/mcp list` lists all servers when sent. This catalog comes from `copilot mcp list --json` in the project directory with the shared environment variables. It describes configured servers, including disabled entries, and does not expose server credentials or tool connection status.

The **model selector** uses the models advertised by the current Copilot session. Focusing the composer or clicking **Load models** connects without sending a model prompt. Switching models keeps the conversation and draft; unavailable choices and failed changes show an error. Model changes apply to the conversation and leave the CLI's default model unchanged.

**New chat** starts a fresh conversation. The session ID and whether it has conversation history are saved with the Obsidian workspace layout; a restored tab reloads its conversation when the composer connects or you send a message. If Copilot reports that the saved session no longer exists, the plugin starts a fresh session and replaces the saved ID. A history-unavailable notice appears only when the saved chat had history or Copilot replayed messages before recovery; empty chats recover silently. Other connection errors remain visible. Closing the tab or unloading the plugin stops its Copilot process and cancels pending approval prompts and MCP catalog queries. Chat supports text prompts; attachments are not included.

The interface uses [assistant-ui](https://github.com/assistant-ui/assistant-ui) (MIT) for its chat components and external-store runtime. Markdown uses Obsidian's renderer, including note links and code formatting. There is no assistant-ui hosted-service dependency.

The chat uses your local CLI sign-in and agent configuration. It does not need the Terminal plugin or a separate web server. The plugin adds no hosted backend; Copilot still connects to its configured model provider and tools. ACP filesystem and terminal client capabilities are not advertised, so Copilot manages its own tools and permissions.

## `_PROJECT.md` format

Put a `_PROJECT.md` at the root of a project folder:

```yaml
---
title: Acme Redesign
links:
  - label: Ticket
    url: https://example.com/ticket/123
read_paths:
  - /absolute/path/to/a/reference/folder
write_paths:
  - /absolute/path/to/the/deliverables/folder
---
```

You don't have to write this by hand — use the panel's gear icon, or right-click a folder → **Create project**.

## Requirements

- **Desktop only** (uses the local filesystem and Electron).
- **[Terminal](https://github.com/polyipseity/obsidian-terminal)** plugin (id `terminal`) — required for Claude Code, Copilot CLI, and plain Terminal buttons. Native Copilot chat works without it.
- **Python 3.9+** for Terminal's integrated shell on macOS. The installer reuses a suitable Python or offers the official Python package.
- **Optional: [Claude Code](https://claude.com/claude-code)** CLI on your `PATH` for the Claude Code button (the plugin also prepends `~/.local/bin`).
- **Optional: Copilot CLI** with ACP support on your login shell's `PATH`, signed in with `copilot login`, for either Copilot interface. Native chat currently supports macOS and Linux. Plain Terminal buttons need neither assistant CLI.

## Install

### macOS installer

The installer targets macOS 12+ on Apple silicon and Intel. Clean-Mac and GUI activation validation is pending. The public command is:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/dfoerderreuther/my-project-obsidian-plugin/main/install.sh)"
```

**Publication status:** this command serves the published installer from the public `main` branch. The empty-folder update in this checkout requires separate publication before it becomes available through that URL. Local implementation does not publish it.

No GitHub login, checkout, Homebrew, git, Node, npm, or developer `.env` is needed. The command downloads and runs a script; review [install.sh](install.sh) before running it. Prompts read from your Terminal even when launched through this one-liner.

Back up your vault and quit Obsidian first. Choose **1** to reuse an existing vault folder or **2** for a new vault in a nonexistent destination or an existing empty directory. Any entry, including a hidden file such as `.DS_Store` or a subdirectory, makes a directory nonempty; use option **1** for intentional reuse. Enter an absolute path, such as `/Users/you/Documents/My Vault`, without surrounding quotes; spaces and `~/` are supported. The installer uses the standard `.obsidian` configuration directory. Custom configuration directories and symlinked configuration/plugin directories are unsupported.

The installer reuses Obsidian from `/Applications`, `~/Applications`, or a Spotlight-detected location without upgrading or overwriting it. If absent, it installs the official universal Obsidian **1.15.1** app into `~/Applications`, with no administrator access needed for the app. Terminal remains pinned to **3.30.1**. On every run, the installer anonymously checks GitHub for the latest published stable **My Project Panel** release, excluding drafts and prereleases. It resolves that release once, downloads its prebuilt `my-project-panel.zip`, validates the manifest against the selected tag (with an optional `v` prefix), and reports the installed version. Discovery, missing-asset, or download failures stop installation without falling back to an older release. For GitHub rate limits, wait and retry. This latest-release update requires separate publication before the public command includes it.

Terminal's integrated shell requires **Python 3.9+**. A suitable existing Python is reused, excluding Apple's Xcode-installation stub. If Python is missing, the installer asks separately before installing the signed universal **Python 3.13.11** package from python.org, which requires an administrator password. Declining stops the installer with instructions. No pip packages are needed on macOS.

The activation prompt displays **[Y/n]** and defaults to **Yes** when you press Return. Enter **n** to decline. Accepting adds both plugin IDs to `.obsidian/community-plugins.json` without duplicating entries on reruns or removing other IDs. Obsidian also keeps a device-local Restricted mode gate: when the vault opens, confirm that you trust it and choose **Turn on community plugins** if prompted. If Restricted mode remains on, use **Settings → Community plugins** to turn it off, then reload Obsidian.

Declining activation installs the files and leaves activation settings unchanged. To activate later, open **Settings → Community plugins**, turn off Restricted mode, and enable **Terminal** and **My Project Panel**. Reload if they are missing from the list.

Notes, unrelated plugins, and existing plugin `data.json` files are preserved. Downloads and manifests are checked before replacement; a failed replacement attempts to restore the previous plugin directories. Reruns check for the latest stable My Project Panel release again and reinstall runtime files while keeping settings. Quit Obsidian and pause vault sync during installation so another process cannot rewrite configuration concurrently. A failed rollback prints the backup location and retains the backups for manual recovery. A stale `.my-project-install.lock` in `.obsidian` or the Obsidian app configuration folder after a forced termination needs manual removal once no installer is running.

The installer registers the selected folder in `~/Library/Application Support/obsidian/obsidian.json` and opens it in Obsidian. Other registered vaults and app settings are preserved, and an existing registration is reused. Registration and plugin replacements share rollback handling. Right-click a folder and choose **Create project**, then use the project's plain **Terminal** button. For a fresh Terminal installation, the installer creates a macOS integrated profile using the detected Python. Existing Terminal profiles remain unchanged; verify their **Python executable** in **Settings → Terminal** if a terminal fails to open. Obsidian or macOS may request normal first-launch permissions.

### Optional assistant setup

The installer does **not** install either assistant CLI. Follow the [Copilot CLI installation guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-getting-started), then run `copilot login` and complete GitHub sign-in with an account permitted to use Copilot. For Claude Code, follow the [official quickstart](https://code.claude.com/docs/en/quickstart), then run `claude` and complete sign-in with an eligible account. Check each vendor's current system requirements; they can exceed the installer's macOS minimum.

Ensure `copilot` or `claude` is on your login shell's `PATH`, then restart Obsidian. Hide unused assistant buttons in **Settings → My Project Panel**. The plain Terminal launcher works without assistant sign-in.

### Manual plugin installation

Install **Terminal** by polyipseity using **Settings → Community plugins → Browse**. Download `my-project-panel.zip` from the [public releases page](https://github.com/dfoerderreuther/my-project-obsidian-plugin/releases/latest), unzip it, and copy the `my-project-panel` folder into `<VAULT>/.obsidian/plugins/`. Enable both plugins in Community plugins and reload Obsidian. Terminal's integrated shell also needs Python on macOS.

### Local development installation (`dev-install.sh`)

Requires git and Node/npm. Clone `https://github.com/dfoerderreuther/my-project-obsidian-plugin.git`, enter the checkout, and run `npm ci`. Copy `.env.example` to `.env` and set `VAULT="/absolute/path/to/My Vault"`.

The original personal installer is preserved locally as `dev-install.sh`. Both `.env` and `dev-install.sh` are ignored by Git, so a fresh clone has neither. To recreate the original installer in a fresh clone, retrieve it from the historical revision before the public installer replacement:

```bash
git show 872ffbb89400eee3048ca8aee8e86b7d81c30c69:install.sh > dev-install.sh
```

Then run `npm run install-plugin` (equivalent to `bash dev-install.sh`). This builds `main.js` and copies `main.js`, `manifest.json`, and `styles.css` into `<VAULT>/.obsidian/plugins/my-project-panel/`. Install and enable Terminal separately, then enable My Project Panel and reload Obsidian.

## Development

```bash
npm run dev            # esbuild watch (unminified, inline sourcemap)
npm run build          # production build (minified)
npm test               # regression tests, including the macOS installer
npm run install-plugin # local dev-install.sh: build + copy to the vault from .env
bash install.sh        # public macOS setup with interactive vault selection
```

Source is split into small modules under `src/` (`model/`, `services/`, `ui/`, `util/`); `main.ts` is just the plugin entry point.
