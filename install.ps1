$ErrorActionPreference = "Stop"

Set-Location $PSScriptRoot

# Load local config (gitignored). Copy .env.example to .env and set VAULT.
$envPath = Join-Path $PSScriptRoot ".env"
if (Test-Path $envPath) {
    Get-Content $envPath | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $key, $value = $line.Split("=", 2)
            $value = $value.Trim().Trim('"').Trim("'")
            Set-Item -Path "env:$($key.Trim())" -Value $value
        }
    }
}

if (-not $env:VAULT) {
    Write-Error "VAULT is not set. Copy .env.example to .env and set your vault path."
    exit 1
}

$PLUGIN_ID = "my-project-panel"
$PLUGIN_DIR = Join-Path $env:VAULT ".obsidian\plugins\$PLUGIN_ID"

Write-Host "Building..."
node esbuild.config.mjs production

Write-Host "Installing to $PLUGIN_DIR"
New-Item -ItemType Directory -Force -Path $PLUGIN_DIR | Out-Null
Copy-Item main.js, manifest.json, styles.css -Destination $PLUGIN_DIR -Force

Write-Host "Done. Reload Obsidian (or toggle the plugin in Settings > Community plugins)."
