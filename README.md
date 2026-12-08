# My Project Panel

An Obsidian plugin that connects your notes to customer/consulting project folders and launches Claude Code with the right scope and context.

Each project folder holds a `_PROJECT.md` describing the project (title, links, and the external folders you read from and write to). The plugin reads it to give you a side panel that ties everything together — notes, external files, links — and to configure and open Claude Code scoped to that project.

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

Click **Copilot** in a project panel to open or focus its chat tab in the lower panel alongside terminal tabs. If no assistant tabs are open, the plugin creates a split below the notes. Each project has a separate conversation. Send with Enter, use Shift+Enter for a new line, and click **Stop** to cancel a turn. Tool activity appears in expandable cards. Permission requests show the choices supplied by Copilot and wait for your decision.

The welcome panel shows the project name and context locations, ordered Notes, Write folders, then Read folders. GitHub Copilot uses Notes for new notes and the first Write folder for new documents. Read folders provide reference material. The Files column lists immediate files and subfolders (marked with `/`), with a 150-character preview followed by `... (count)` when shortened. The count includes visible files only, excluding subfolder contents, hidden entries, and temporary Office files. Unreadable folders are identified.

Type **/** to browse Copilot's available commands and skills, including plugin-qualified skill names. Filter by typing, navigate with Up/Down, and accept with Tab or Enter. Escape dismisses suggestions. Accepting a suggestion fills the composer; it does not send the message.

Type **/mcp** to browse configured MCP servers, with their source and enabled/disabled state. Selecting a server fills `/mcp show <name>`; `/mcp list` lists all servers when sent. This catalog comes from `copilot mcp list --json` in the project directory with the shared environment variables. It describes configured servers, including disabled entries, and does not expose server credentials or tool connection status.

The **model selector** uses the models advertised by the current Copilot session. Focusing the composer or clicking **Load models** connects without sending a model prompt. Switching models keeps the conversation and draft; unavailable choices and failed changes show an error. Model changes apply to the conversation and leave the CLI's default model unchanged.

**New chat** starts a fresh conversation. The session ID and whether it has conversation history are saved with the Obsidian workspace layout; a restored tab reloads its conversation when the composer connects or you send a message. If Copilot reports that the saved session no longer exists, the plugin starts a fresh session and replaces the saved ID. A history-unavailable notice appears only when the saved chat had history or Copilot replayed messages before recovery; empty chats recover silently. Other connection errors remain visible. Closing the tab or unloading the plugin stops its Copilot process and cancels pending approval prompts and MCP catalog queries. Chat supports text prompts; attachments and structured question forms are not included.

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
- **[Claude Code](https://claude.com/claude-code)** CLI on your `PATH` (the plugin also prepends `~/.local/bin`).
- **Copilot CLI** with ACP support on your login shell's `PATH`, signed in with `copilot login`, for either Copilot interface. Native chat currently supports macOS and Linux.

## Install

This is not (yet) in the community plugin store — install it manually, either from source or from a prebuilt zip.

1. Install the required **Terminal** plugin: in Obsidian, **Settings → Community plugins → Browse**, search "Terminal" (by polyipseity), install and enable it.

### Option A: from source (`install.sh`)

Requires `git` and Node/npm.

2. Clone the repo and install dependencies:
   ```bash
   git clone <repo-url>
   cd my-project-panel
   npm install
   ```
3. Point the installer at your vault. Copy the example env and set your vault path:
   ```bash
   cp .env.example .env
   # edit .env → VAULT="/absolute/path/to/your/ObsidianVault"
   ```
4. Build and install into the vault:
   ```bash
   bash install.sh
   ```
   This builds `main.js` and copies `main.js`, `manifest.json`, and `styles.css` into
   `<VAULT>/.obsidian/plugins/my-project-panel/`.
5. In Obsidian: **Settings → Community plugins**, enable **My Project Panel** (reload Obsidian if it doesn't appear).

`.env` is gitignored — your vault path never leaves your machine.

### Option B: from a prebuilt zip (no git/npm needed)

2. Download `my-project-panel.zip` from the [Releases page](../../releases/latest).
3. Unzip it — you get a `my-project-panel/` folder containing `main.js`, `manifest.json`, `styles.css`.
4. Copy that folder into `<VAULT>/.obsidian/plugins/` (create `.obsidian/plugins/` if it doesn't exist; it's hidden, so enable hidden files in Finder/Explorer or navigate to it directly).
5. In Obsidian: **Settings → Community plugins**, enable **My Project Panel** (reload Obsidian if it doesn't appear).

## Development

```bash
npm run dev     # esbuild watch (unminified, inline sourcemap)
npm run build   # production build (minified)
npm test        # settings and ACP regression tests
bash install.sh # build + copy into the vault from .env
```

Source is split into small modules under `src/` (`model/`, `services/`, `ui/`, `util/`); `main.ts` is just the plugin entry point.
