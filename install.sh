#!/bin/bash
# Public macOS installer. Compatible with the system Bash 3.2.
set -Eeuo pipefail

work=""
transaction=""
config=""
lock=""
app_stage=""
mounted=no
committed=0
entries=()
originals=()
registry=""
registry_stage=""
registry_lock=""
registry_changed=no
registry_original=no
panel_version=""

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  local status=$1 i relative destination backup restore_failed=0
  trap - EXIT
  set +e
  if [ "$committed" -eq 0 ]; then
    if [ "$registry_changed" = yes ]; then
      if [ "$registry_original" = yes ]; then
        mv "$registry_stage/backup.json" "$registry" || restore_failed=1
      else
        rm -f -- "$registry" || restore_failed=1
      fi
    fi
    for ((i=${#entries[@]}-1; i>=0; i--)); do
      relative=${entries[$i]}
      destination="$config/$relative"
      backup="$transaction/backup/$relative"
      if [ -e "$backup" ]; then
        if rm -rf -- "$destination"; then
          mv "$backup" "$destination" || restore_failed=1
        else
          restore_failed=1
        fi
      elif [ "${originals[$i]}" = no ]; then
        rm -rf -- "$destination" || restore_failed=1
      fi
    done
  fi
  if [ "$restore_failed" -ne 0 ]; then
    printf 'Error: automatic restore failed. Backup directories retained: %s %s\n' "$transaction/backup" "$registry_stage" >&2
    status=1
  else
    if [ -n "$transaction" ]; then rm -rf -- "$transaction" || status=1; fi
    if [ -n "$registry_stage" ]; then rm -rf -- "$registry_stage" || status=1; fi
  fi
  if [ -n "$app_stage" ]; then
    rm -rf -- "$app_stage" || status=1
  fi
  if [ -n "$work" ]; then
    if [ "$mounted" = yes ] && ! hdiutil detach "$work/mount" -quiet; then
      printf 'Error: could not detach the Obsidian disk image. Temporary files retained at %s\n' "$work" >&2
      status=1
    else
      rm -rf -- "$work" || status=1
    fi
  fi
  if [ -n "$lock" ]; then
    rmdir "$lock" || status=1
  fi
  if [ -n "$registry_lock" ]; then
    rmdir "$registry_lock" || status=1
  fi
  exit "$status"
}

prompt() {
  printf '%s' "$1" >&3
  IFS= read -r answer <&3 || fail "No answer received. Run this installer in an interactive Terminal window."
}

confirm() {
  prompt "$1 [y/N] "
  case "$answer" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

download() {
  printf 'Downloading %s\n' "$1"
  curl --disable --fail --location --show-error --silent --retry 2 \
    --connect-timeout 30 --max-time 900 --proto '=https' --proto-redir '=https' \
    "$1" -o "$2" || fail "Download failed: $1. Existing plugin files have not been replaced."
  [ -s "$2" ] || fail "Empty download: $1"
}

json() {
  osascript -l JavaScript "$work/json.js" "$@"
}

prepare_json() {
  cat > "$work/json.js" <<'JAVASCRIPT'
ObjC.import("Foundation");
function readJSON(path) {
  var error = Ref();
  var text = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, error);
  if (!text) throw new Error("Cannot read " + path);
  return JSON.parse(ObjC.unwrap(text));
}
function object(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object; existing settings were left unchanged");
  }
  return value;
}
function run(args) {
  switch (args[0]) {
    case "panel-release":
      var release = object(readJSON(args[1]));
      if (release.draft !== false || release.prerelease !== false ||
          typeof release.tag_name !== "string" ||
          !/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.tag_name)) {
        throw new Error("Latest My Project Panel release is not a valid published stable version");
      }
      var assetURL = "https://github.com/dfoerderreuther/my-project-obsidian-plugin/releases/download/" +
        release.tag_name + "/my-project-panel.zip";
      if (!Array.isArray(release.assets) || !release.assets.some(function(asset) {
        return asset && asset.name === "my-project-panel.zip" &&
          asset.state === "uploaded" && asset.browser_download_url === assetURL;
      })) {
        throw new Error("Latest My Project Panel release has no uploaded my-project-panel.zip asset. Ask the maintainer to repair the release and retry");
      }
      return release.tag_name;
    case "manifest":
      var manifest = object(readJSON(args[1]));
      if (manifest.id !== args[2] || manifest.version !== args[3] ||
          typeof manifest.minAppVersion !== "string" || typeof manifest.name !== "string") {
        throw new Error("Unexpected plugin manifest: " + args[1]);
      }
      return "";
    case "activate":
      var enabled = args[1] === "-" ? [] : readJSON(args[1]);
      if (!Array.isArray(enabled) || enabled.some(function(id) { return typeof id !== "string"; })) {
        throw new Error("community-plugins.json must contain an array of plugin IDs");
      }
      ["terminal", "my-project-panel"].forEach(function(id) {
        if (enabled.indexOf(id) === -1) enabled.push(id);
      });
      return JSON.stringify(enabled, null, 2);
    case "profile":
      return JSON.stringify({ profiles: { darwinIntegratedDefault: {
        type: "integrated", executable: "/bin/zsh", args: ["--login"],
        pythonExecutable: args[1], platforms: { darwin: true },
        name: "", followTheme: true, restoreHistory: false
      } } }, null, 2);
    case "uri":
      return "obsidian://open?path=" + encodeURIComponent(args[1]);
    case "app-version":
      if (!/^\d+\.\d+(?:\.\d+)?$/.test(args[1])) throw new Error("Unrecognized Obsidian version: " + args[1]);
      var version = args[1].split(".").map(Number);
      if (version[0] < 1 || (version[0] === 1 &&
          (version[1] < 4 || (version[1] === 4 && (version[2] || 0) < 11)))) {
        throw new Error("Update Obsidian to 1.4.11 or later at https://obsidian.md/download then rerun the installer");
      }
      return "";
    case "register":
      var state = args[1] === "-" ? {} : object(readJSON(args[1]));
      if (state.vaults === undefined) state.vaults = {};
      var vaults = object(state.vaults);
      var selectedPath = ObjC.unwrap($(args[2]).stringByResolvingSymlinksInPath);
      var found = Object.keys(vaults).some(function(id) {
        var entry = object(vaults[id]);
        if (typeof entry.path !== "string") throw new Error("Invalid vault registry entry: " + id);
        return ObjC.unwrap($(entry.path).stringByResolvingSymlinksInPath) === selectedPath;
      });
      if (!found) {
        var id;
        do {
          id = ObjC.unwrap($.NSUUID.UUID.UUIDString).replace(/-/g, "").slice(0, 16).toLowerCase();
        } while (Object.prototype.hasOwnProperty.call(vaults, id));
        vaults[id] = { path: args[2], ts: Date.now(), open: true };
      }
      return JSON.stringify(state, null, 2);
    default:
      throw new Error("Unknown JSON operation");
  }
}
JAVASCRIPT
}

find_obsidian() {
  local candidate
  for candidate in /Applications/Obsidian.app "$HOME/Applications/Obsidian.app"; do
    if [ -d "$candidate" ]; then
      printf '%s\n' "$candidate"
      return
    fi
  done
  # Spotlight also finds installations outside the standard Applications folders.
  mdfind 'kMDItemCFBundleIdentifier == "md.obsidian"' | while IFS= read -r candidate; do
    case "$candidate" in
      /Volumes/*) continue ;;
      *.app)
        if [ -d "$candidate" ]; then
          printf '%s\n' "$candidate"
          break
        fi
        ;;
    esac
  done
}

install_obsidian() {
  local destination="$HOME/Applications/Obsidian.app"
  [ ! -e "$destination" ] || fail "Refusing to overwrite $destination"
  download "https://github.com/obsidianmd/obsidian-releases/releases/download/v1.15.1/Obsidian-1.15.1.dmg" "$work/Obsidian.dmg"
  mkdir "$work/mount"
  mounted=yes
  hdiutil attach "$work/Obsidian.dmg" -readonly -nobrowse -mountpoint "$work/mount" -quiet
  codesign --verify --deep --strict "$work/mount/Obsidian.app"
  spctl --assess --type execute "$work/mount/Obsidian.app"
  mkdir -p "$HOME/Applications"
  # Copy on the destination filesystem, so a failed copy cannot expose a partial app.
  app_stage=$(mktemp -d "$HOME/Applications/.obsidian-install.XXXXXX")
  if ! ditto "$work/mount/Obsidian.app" "$app_stage/Obsidian.app"; then
    rm -rf -- "$app_stage"
    fail "Could not copy Obsidian to $HOME/Applications"
  fi
  if ! mv "$app_stage/Obsidian.app" "$destination"; then
    rm -rf -- "$app_stage"
    fail "Could not install Obsidian at $destination"
  fi
  rmdir "$app_stage"
  app_stage=""
  hdiutil detach "$work/mount" -quiet
  mounted=no
  app="$destination"
}

find_python() {
  local candidate
  for candidate in "$(command -v python3 || true)" \
    /Library/Frameworks/Python.framework/Versions/Current/bin/python3 \
    /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    # The system python3 stub can trigger an unrelated Xcode installation.
    [ "$candidate" != /usr/bin/python3 ] || continue
    if [ -n "$candidate" ] && [ -x "$candidate" ] &&
      "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
      printf '%s\n' "$candidate"
      return
    fi
  done
}

prepare_python() {
  python=$(find_python)
  if [ -z "$python" ]; then
    printf 'Terminal needs Python 3.9 or later for its integrated shell.\n'
    confirm "Install Python 3.13.11 from python.org (administrator password required)?" ||
      fail "Install Python 3.9+ from https://www.python.org/downloads/macos/ and run this installer again."
    download "https://www.python.org/ftp/python/3.13.11/python-3.13.11-macos11.pkg" "$work/Python.pkg"
    pkgutil --check-signature "$work/Python.pkg"
    sudo /usr/sbin/installer -pkg "$work/Python.pkg" -target /
    python=$(find_python)
    [ -n "$python" ] || fail "Python installation completed, but a working Python 3.9+ could not be found."
  fi
  printf 'Using Python: %s\n' "$python"
}

stage_plugins() {
  local id file panel_tag
  printf 'Checking the latest published stable My Project Panel release...\n'
  if ! curl --disable --fail --location --show-error --silent --retry 2 \
    --connect-timeout 30 --max-time 120 --proto '=https' --proto-redir '=https' \
    --header 'Cache-Control: no-cache' \
    "https://api.github.com/repos/dfoerderreuther/my-project-obsidian-plugin/releases/latest" \
    -o "$work/panel-release.json"; then
    fail "Cannot discover the latest My Project Panel release. Check your connection; for GitHub HTTP 403/429 rate limits, wait and retry. No older release will be installed."
  fi
  panel_tag=$(json panel-release "$work/panel-release.json")
  panel_version=${panel_tag#v}
  mkdir -p "$work/downloads/terminal" "$work/downloads/my-project-panel"
  for file in main.js manifest.json styles.css; do
    download "https://github.com/polyipseity/obsidian-terminal/releases/download/3.30.1/$file" "$work/downloads/terminal/$file"
  done
  download "https://github.com/dfoerderreuther/my-project-obsidian-plugin/releases/download/$panel_tag/my-project-panel.zip" "$work/panel.zip"
  unzip -tq "$work/panel.zip"
  # Extract only the expected files to fixed paths, ignoring archive path metadata.
  for file in main.js manifest.json styles.css; do
    unzip -p "$work/panel.zip" "my-project-panel/$file" > "$work/downloads/my-project-panel/$file" ||
      fail "Missing or unreadable My Project Panel runtime file in release $panel_tag: $file"
  done
  json manifest "$work/downloads/terminal/manifest.json" terminal 3.30.1
  json manifest "$work/downloads/my-project-panel/manifest.json" my-project-panel "$panel_version"
  for id in terminal my-project-panel; do
    for file in main.js manifest.json styles.css; do
      [ -f "$work/downloads/$id/$file" ] && [ ! -L "$work/downloads/$id/$file" ] &&
        [ -s "$work/downloads/$id/$file" ] || fail "Missing or invalid $id/$file"
    done
  done
}

replace_entry() {
  local relative=$1 destination="$config/$1"
  entries+=("$relative")
  if [ -e "$destination" ]; then
    originals+=(yes)
    mv "$destination" "$transaction/backup/$relative"
  else
    originals+=(no)
  fi
  mv "$transaction/new/$relative" "$destination"
}

prepare_registry() {
  local directory="$HOME/Library/Application Support/obsidian" current=-
  registry="$directory/obsidian.json"
  [ ! -L "$directory" ] && [ ! -L "$registry" ] || fail "Symlinked Obsidian app configuration is unsupported."
  mkdir -p "$directory"
  if mkdir "$directory/.my-project-install.lock"; then
    registry_lock="$directory/.my-project-install.lock"
  else
    fail "Cannot lock Obsidian's vault registry. Check write permissions and other installers."
  fi
  registry_stage=$(mktemp -d "$directory/.my-project-register.XXXXXX")
  if [ -e "$registry" ]; then
    [ -f "$registry" ] || fail "The Obsidian vault registry is not a regular file: $registry"
    registry_original=yes
    current="$registry"
    cp -p "$registry" "$registry_stage/backup.json"
  fi
  json register "$current" "$vault" > "$registry_stage/new.json"
  if [ "$registry_original" = yes ]; then
    chmod "$(stat -f '%Lp' "$registry")" "$registry_stage/new.json"
  else
    chmod 600 "$registry_stage/new.json"
  fi
}

install_plugins() {
  local id file activation=-
  config="$vault/.obsidian"
  [ ! -L "$config" ] && [ ! -L "$config/plugins" ] || fail "Symlinked vault configuration directories are unsupported."
  mkdir -p "$config/plugins"
  if mkdir "$config/.my-project-install.lock"; then
    lock="$config/.my-project-install.lock"
  else
    fail "Cannot lock $config. Check write permissions and whether another installer is running."
  fi
  transaction=$(mktemp -d "$config/.my-project-install.XXXXXX")
  mkdir -p "$transaction/new/plugins" "$transaction/backup/plugins"
  for id in terminal my-project-panel; do
    [ ! -L "$config/plugins/$id" ] || fail "Refusing to replace symlinked plugin directory: $id"
    [ ! -e "$config/plugins/$id" ] || [ -d "$config/plugins/$id" ] ||
      fail "Plugin destination is not a directory: $config/plugins/$id"
    mkdir "$transaction/new/plugins/$id"
    if [ -d "$config/plugins/$id" ]; then
      cp -pR "$config/plugins/$id/." "$transaction/new/plugins/$id/"
    fi
    for file in main.js manifest.json styles.css; do
      [ ! -L "$transaction/new/plugins/$id/$file" ] || fail "Symlinked runtime file: $id/$file"
      [ ! -e "$transaction/new/plugins/$id/$file" ] || [ -f "$transaction/new/plugins/$id/$file" ] ||
        fail "Plugin runtime destination is not a regular file: $id/$file"
      cp "$work/downloads/$id/$file" "$transaction/new/plugins/$id/$file"
    done
  done
  # Existing Terminal profiles and all other plugin data remain byte-for-byte unchanged.
  if [ ! -e "$transaction/new/plugins/terminal/data.json" ] && [ ! -L "$transaction/new/plugins/terminal/data.json" ]; then
    json profile "$python" > "$transaction/new/plugins/terminal/data.json"
  fi
  if [ "$activate" = yes ]; then
    [ ! -L "$config/community-plugins.json" ] || fail "Symlinked activation settings are unsupported."
    if [ -e "$config/community-plugins.json" ]; then
      activation="$config/community-plugins.json"
    fi
    json activate "$activation" > "$transaction/new/community-plugins.json"
    if [ "$activation" != - ]; then
      chmod "$(stat -f '%Lp' "$activation")" "$transaction/new/community-plugins.json"
    fi
  fi
  prepare_registry
  replace_entry plugins/terminal
  replace_entry plugins/my-project-panel
  if [ "$activate" = yes ]; then
    replace_entry community-plugins.json
  fi
  registry_changed=yes
  mv "$registry_stage/new.json" "$registry"
  committed=1
}

main() {
  local answer choice app python vault activate=no version uri vault_entries
  [ "$(uname -s)" = Darwin ] || fail "This installer supports macOS only."
  version=$(sw_vers -productVersion)
  [ "${version%%.*}" -ge 12 ] || fail "macOS 12 or later is required."
  case "$(uname -m)" in arm64|x86_64) ;; *) fail "Only Apple silicon and Intel Macs are supported." ;; esac
  exec 3<>/dev/tty || fail "Open Terminal and run this installer interactively."
  trap 'cleanup $?' EXIT
  trap 'printf "Error: installation stopped at line %s. Check the error above.\n" "$LINENO" >&2' ERR
  trap 'exit 130' INT
  trap 'exit 143' TERM
  printf 'Obsidian + Terminal + My Project Panel installer\nBack up your vault before updating plugins. Quit Obsidian before continuing.\n'
  prompt "Press Return once Obsidian is closed: "
  if pgrep -u "$(id -u)" -x Obsidian >/dev/null; then
    fail "Obsidian is still running. Quit it and run this installer again."
  fi
  prompt "Use an existing vault [1] or create a new vault [2]? "
  choice=$answer
  case "$choice" in 1|2) ;; *) fail "Choose 1 or 2." ;; esac
  prompt "Vault folder path (spaces are supported; do not add quotes): "
  case "$answer" in
    "~") vault=$HOME ;;
    "~/"*) vault="$HOME/${answer:2}" ;;
    /*) vault=$answer ;;
    *) fail "Enter an absolute path, such as $HOME/Documents/My Vault." ;;
  esac
  if [ "$choice" = 1 ]; then
    [ -d "$vault" ] || fail "Existing vault folder not found: $vault"
  else
    if [ -e "$vault" ] || [ -L "$vault" ]; then
      [ -d "$vault" ] && [ ! -L "$vault" ] ||
        fail "New vault destination must be a directory, not a file or symbolic link: $vault"
      vault_entries=$(find "$vault" -mindepth 1 -maxdepth 1 -exec printf x \;) ||
        fail "Cannot inspect new vault directory. Check its permissions: $vault"
      [ -z "$vault_entries" ] ||
        fail "New vault directory is not empty: $vault. Choose an empty folder or select existing vault [1] to reuse it."
    else
      mkdir -p "$vault" || fail "Cannot create vault: $vault"
    fi
  fi
  vault=$(cd "$vault" && pwd -P)
  [ -w "$vault" ] || fail "Vault is not writable: $vault"
  printf 'Community plugins execute code with your account permissions.\n'
  prompt "Add Terminal and My Project Panel to the enabled plugins in this vault? [Y/n] "
  case "$answer" in ""|y|Y|yes|YES) activate=yes ;; esac
  work=$(mktemp -d "${TMPDIR:-/tmp}/my-project-installer.XXXXXX")
  prepare_json
  stage_plugins
  prepare_python
  app=$(find_obsidian)
  if [ -n "$app" ]; then
    printf 'Reusing Obsidian: %s\n' "$app"
  else
    install_obsidian
  fi
  [ "$(plutil -extract CFBundleIdentifier raw -o - "$app/Contents/Info.plist")" = md.obsidian ] ||
    fail "The detected app is not a valid Obsidian installation: $app"
  json app-version "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")"
  install_plugins
  uri=$(json uri "$vault")
  open -a "$app" "$uri" || fail "Files are installed, but Obsidian could not open the vault. Open it manually: $vault"
  printf '\nInstalled Terminal 3.30.1 and My Project Panel %s in %s\n' "$panel_version" "$vault"
  if [ "$activate" = yes ]; then
    printf 'Both plugins are in the enabled list. In Obsidian, trust this vault and turn on community plugins if prompted.\n'
    printf 'If Restricted mode is on, open Settings > Community plugins > Turn on community plugins. Reload Obsidian afterward.\n'
  else
    printf 'Activation settings were left unchanged. To activate manually, open Settings > Community plugins,\nturn off Restricted mode, then enable Terminal and My Project Panel. Reload Obsidian if needed.\n'
  fi
  printf 'Create a project with a folder context menu > Create project, then use its Terminal button.\n'
  printf 'For an existing Terminal profile, check its Python executable in Settings > Terminal: %s\n' "$python"
  printf '\nOptional assistants (neither CLI was installed):\n'
  printf 'Copilot CLI: follow https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-getting-started then run copilot login.\n'
  printf 'Claude Code: follow https://code.claude.com/docs/en/quickstart then run claude and complete sign-in.\n'
  printf 'Put optional CLIs on your login shell PATH. Hide unused assistant buttons in Settings > My Project Panel.\n'
}

main "$@"
