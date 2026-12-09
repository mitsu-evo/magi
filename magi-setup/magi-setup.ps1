# magi-setup.ps1 - MAGI-only Windows installer.
#
# Installs only what MAGI itself needs:
#   1. prerequisites: git, Node.js 20+, npm
#   2. MAGI checkout (clone or update) + npm install + npm run build
#   3. .env.local from .env.local.example when missing
#   4. OpenCode integration: mcp.servers.magi entry, commands\magi, skills\magi
#   5. VS Code extension from magi.vsix next to this script (when code CLI exists)
#
# Deliberately NOT included: headroom / blender / Tavily / xAI / plamo / other
# plugins or skills. MAGI has no dependency on them.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\magi-setup.ps1
#   powershell -ExecutionPolicy Bypass -File .\magi-setup.ps1 -InstallDir D:\tools\magi
#   powershell -ExecutionPolicy Bypass -File .\magi-setup.ps1 -Check        # dry run
#   powershell -ExecutionPolicy Bypass -File .\magi-setup.ps1 -NoOpenCode   # MAGI only
#   powershell -ExecutionPolicy Bypass -File .\magi-setup.ps1 -SkipExtension
#
# Targets Windows PowerShell 5.1.

[CmdletBinding()]
param(
    $InstallDir = 'C:\AI\magi-vscode',
    $RepoUrl = 'https://github.com/mitsu-evo/magi.git',
    [switch]$Check,          # dry run: print actions, change nothing
    [switch]$NoOpenCode,     # skip OpenCode config/commands/skill
    [switch]$SkipExtension,  # skip magi.vsix installation
    [switch]$ForceMcp,       # overwrite an existing mcp.servers.magi entry
    [switch]$NonInteractive
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -ne 5) {
    throw "Run this with Windows PowerShell 5.1 (powershell.exe), not pwsh.exe."
}
if ($NonInteractive) { $env:MAGI_SETUP_NONINTERACTIVE = '1' }

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$logDir = Join-Path $env:LOCALAPPDATA 'magi-setup\logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir ("$stamp.log")

# Script directory works for .ps1 and ps2exe exe; fall back to the exe location.
$scriptDir = $PSScriptRoot
if (-not $scriptDir) {
    try { $scriptDir = Split-Path -Parent ([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName) } catch { $scriptDir = (Get-Location).Path }
}

function Write-Log {
    param([string]$Message, [ValidateSet('info', 'ok', 'skip', 'warn', 'error')][string]$Level = 'info')
    $line = "[{0}] {1}" -f $Level, $Message
    switch ($Level) {
        'error' { Write-Host $line -ForegroundColor Red }
        'warn' { Write-Host $line -ForegroundColor Yellow }
        'ok' { Write-Host $line -ForegroundColor Green }
        default { Write-Host $line }
    }
    try { Add-Content -Path $logFile -Value ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss'), $line) -Encoding UTF8 } catch { }
}

function Invoke-NativeChecked {
    param([string]$Exe, [string[]]$Arguments, [string]$StepName)
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$StepName failed (exit $LASTEXITCODE). See log: $logFile" }
}

Write-Log "magi-setup start (log: $logFile)" 'info'

# --- 1. prerequisites ------------------------------------------------------
foreach ($cmd in @('git', 'node', 'npm')) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        throw "$cmd not found on PATH. Install it first (Node.js 20+ from nodejs.org)."
    }
}
$nodeMajor = & node -p "process.versions.node.split('.')[0]"
if ([int]$nodeMajor -lt 20) {
    throw "Node.js 20+ is required (found $(node --version))."
}
Write-Log "prereq ok: node $(node --version), npm $(npm --version)" 'ok'

# --- 2. checkout + build ---------------------------------------------------
if (-not (Test-Path (Join-Path $InstallDir 'package.json'))) {
    if ($Check) {
        Write-Log "dry run: would clone $RepoUrl -> $InstallDir" 'ok'
    }
    else {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallDir) | Out-Null
        Invoke-NativeChecked -Exe 'git' -Arguments @('clone', '--depth', '1', $RepoUrl, $InstallDir) -StepName 'git clone (magi)'
        Write-Log "cloned MAGI -> $InstallDir" 'ok'
    }
}
else {
    Write-Log "checkout exists: $InstallDir (not updated; replace the folder to upgrade)" 'skip'
}

if ($Check) {
    Write-Log "dry run: would run npm install + npm run build in $InstallDir" 'ok'
    if (-not (Test-Path (Join-Path $InstallDir '.env.local'))) {
        Write-Log "dry run: would create .env.local from .env.local.example" 'ok'
    }
    Write-Log "dry run: would register mcp.servers.magi and copy commands/skills" 'ok'
    $vsixPreview = Get-ChildItem $scriptDir -Filter '*.vsix' -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($vsixPreview) { Write-Log "dry run: would install extension $($vsixPreview.Name) when code CLI exists" 'ok' }
    Write-Log "magi-setup dry run done" 'ok'
    exit 0
}

Push-Location $InstallDir
try {
    Write-Log "npm install" 'info'
    Invoke-NativeChecked -Exe 'npm' -Arguments @('install', '--no-audit', '--no-fund') -StepName 'npm install (magi)'
    Write-Log "npm run build" 'info'
    Invoke-NativeChecked -Exe 'npm' -Arguments @('run', 'build') -StepName 'npm run build (magi)'
}
finally { Pop-Location }

$serverJs = Join-Path $InstallDir 'dist\mcp\server.js'
if (-not (Test-Path $serverJs)) { throw "build did not produce $serverJs" }
Write-Log "build ok: $serverJs" 'ok'

# --- 3. .env.local ---------------------------------------------------------
$envFile = Join-Path $InstallDir '.env.local'
$envExample = Join-Path $InstallDir '.env.local.example'
if (Test-Path $envFile) {
    Write-Log ".env.local already exists (left unchanged)" 'skip'
}
elseif (Test-Path $envExample) {
    Copy-Item $envExample $envFile
    Write-Log ".env.local created from template - set the three API keys (never commit it)" 'warn'
}
else {
    Write-Log ".env.local.example not found in checkout; create .env.local manually" 'warn'
}

# --- 4. OpenCode integration ----------------------------------------------
if ($NoOpenCode) {
    Write-Log "OpenCode integration skipped (-NoOpenCode)" 'skip'
}
else {
    $ocDir = Join-Path $env:USERPROFILE '.config\opencode'
    $ocConfig = Join-Path $ocDir 'opencode.jsonc'
    $backupDir = Join-Path $ocDir 'magi-setup-backups'
    New-Item -ItemType Directory -Force -Path $ocDir | Out-Null

    # --- 4a. mcp.servers.magi entry ---------------------------------------
    $serverValue = [PSCustomObject]@{
        type    = 'local'
        command = @('node', $serverJs, '--transport', 'stdio')
    }
    $mcpValue = [PSCustomObject]@{ servers = [PSCustomObject]@{ magi = $serverValue } }

    if (-not (Test-Path $ocConfig)) {
        [IO.File]::WriteAllText($ocConfig, (@{ mcp = $mcpValue } | ConvertTo-Json -Depth 20), $utf8NoBom)
        Write-Log "created $ocConfig with mcp.servers.magi" 'ok'
    }
    else {
        $bytes = [IO.File]::ReadAllBytes($ocConfig)
        $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
        $text = [IO.File]::ReadAllText($ocConfig)

        # comment scanner (strings respected)
        $inString = $false; $escaped = $false; $hasComments = $false
        for ($i = 0; $i -lt $text.Length; $i++) {
            $c = $text[$i]
            if ($inString) {
                if ($escaped) { $escaped = $false }
                elseif ($c -eq [char]'\') { $escaped = $true }
                elseif ($c -eq [char]'"') { $inString = $false }
            }
            else {
                if ($c -eq [char]'"') { $inString = $true }
                elseif ($c -eq [char]'/' -and $i + 1 -lt $text.Length -and ($text[$i + 1] -eq [char]'/' -or $text[$i + 1] -eq [char]'*')) { $hasComments = $true; break }
            }
        }

        if ($hasComments) {
            $snippet = Join-Path $ocDir 'opencode.magi-snippet.jsonc'
            [IO.File]::WriteAllText($snippet, ($mcpValue | ConvertTo-Json -Depth 20), $utf8NoBom)
            Write-Log "config has comments; not modified. merge snippet manually: $snippet" 'warn'
        }
        else {
            $cfg = $null
            try { $cfg = $text | ConvertFrom-Json }
            catch {
                $snippet = Join-Path $ocDir 'opencode.magi-snippet.jsonc'
                [IO.File]::WriteAllText($snippet, ($mcpValue | ConvertTo-Json -Depth 20), $utf8NoBom)
                Write-Log "config is not valid JSON; not modified. merge snippet manually: $snippet" 'warn'
            }
            if ($cfg) {
                $changed = $false
                if (-not $cfg.PSObject.Properties['mcp']) {
                    Add-Member -InputObject $cfg -MemberType NoteProperty -Name mcp -Value $mcpValue
                    $changed = $true
                }
                elseif (-not $cfg.mcp.PSObject.Properties['servers']) {
                    Add-Member -InputObject $cfg.mcp -MemberType NoteProperty -Name servers -Value $mcpValue.servers
                    $changed = $true
                }
                elseif ($cfg.mcp.servers.PSObject.Properties['magi']) {
                    if ($ForceMcp) {
                        Add-Member -InputObject $cfg.mcp.servers -MemberType NoteProperty -Name magi -Value $serverValue -Force
                        $changed = $true
                    }
                    else {
                        Write-Log "mcp.servers.magi already exists (use -ForceMcp to replace)" 'skip'
                    }
                }
                else {
                    Add-Member -InputObject $cfg.mcp.servers -MemberType NoteProperty -Name magi -Value $serverValue
                    $changed = $true
                }

                if ($changed) {
                    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
                    Copy-Item $ocConfig (Join-Path $backupDir ("opencode.jsonc.$stamp"))
                    $json = $cfg | ConvertTo-Json -Depth 20
                    $null = ($json | ConvertFrom-Json)  # validate before replacing
                    [IO.File]::WriteAllText($ocConfig, $json, (New-Object System.Text.UTF8Encoding($hasBom)))
                    Write-Log "registered mcp.servers.magi in $ocConfig" 'ok'
                }
            }
        }
    }

    # --- 4b. slash commands + skill ---------------------------------------
    function Copy-WithBackup([string]$Source, [string]$Destination, [string]$Label) {
        if (Test-Path $Destination) {
            New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
            $bak = Join-Path $backupDir ((Split-Path -Leaf $Destination) + ".$stamp")
            Move-Item $Destination $bak -Force
        }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Destination) | Out-Null
        Copy-Item $Source $Destination -Recurse -Force
        Write-Log "installed $Label" 'ok'
    }

    $cmdSrc = Join-Path $InstallDir 'integrations\opencode\commands\magi'
    if (Test-Path $cmdSrc) {
        Copy-WithBackup -Source $cmdSrc -Destination (Join-Path $ocDir 'commands\magi') -Label 'commands\magi (slash commands)'
    }
    $skillSrc = Join-Path $InstallDir 'skill\magi'
    if (Test-Path $skillSrc) {
        Copy-WithBackup -Source $skillSrc -Destination (Join-Path $ocDir 'skills\magi') -Label 'skills\magi (agent skill)'
    }
}

# --- 5. VS Code extension (magi.vsix next to this script) ------------------
if ($SkipExtension) {
    Write-Log "VS Code extension skipped (-SkipExtension)" 'skip'
}
else {
    $vsix = Get-ChildItem $scriptDir -Filter '*.vsix' -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $vsix) {
        Write-Log "no .vsix next to this script; install the extension manually from VS Code" 'warn'
    }
    else {
        $code = Get-Command code -ErrorAction SilentlyContinue
        if (-not $code) {
            Write-Log "'code' CLI not found on PATH; install $($vsix.FullName) via VS Code > Extensions > ... > Install from VSIX" 'warn'
        }
        else {
            & code --install-extension $vsix.FullName --force
            if ($LASTEXITCODE -ne 0) {
                Write-Log "VS Code extension install failed (exit $LASTEXITCODE): $($vsix.Name)" 'warn'
            }
            else {
                Write-Log "installed VS Code extension: $($vsix.Name)" 'ok'
            }
        }
    }
}

# --- done ------------------------------------------------------------------
Write-Log "" 'info'
Write-Log "MAGI is ready." 'ok'
Write-Log "  1. Edit $envFile and set the three API keys." 'info'
Write-Log "  2. Restart OpenCode; the 'magi' MCP server registers from $ocConfig" 'info'
Write-Log "  3. Try the /magi-consult /magi-review commands (after restart)" 'info'
Write-Log "Done. log: $logFile" 'ok'
