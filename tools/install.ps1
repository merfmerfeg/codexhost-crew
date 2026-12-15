param(
    [string]$CliPath = $env:CODEXHOST_CLI_PATH,
    [switch]$BuildOnly
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -Raw -LiteralPath (Join-Path $project 'manifest.json') | ConvertFrom-Json
$port = if ($env:CODEXHOST_CONSOLE_PORT) { $env:CODEXHOST_CONSOLE_PORT } else { '4399' }
$api = "http://127.0.0.1:$port/api/extensions"
$headers = @{ 'x-codexhost-console' = '1' }

function New-ExtensionArchive {
    $dist = Join-Path $project 'dist'
    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    $zip = Join-Path $dist 'crew.zip'
    $pendingZip = Join-Path $dist ([guid]::NewGuid().ToString() + '.zip')
    $timestamp = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
    try {
        $archive = [IO.Compression.ZipFile]::Open($pendingZip, 'Create')
        try {
            $files = @('manifest.json', 'web.mjs', 'launcher.mjs', 'crew-model.mjs', 'crew-icons.mjs', 'crew-messages.mjs', 'crew-editor.mjs', 'crew-library.mjs',
                'crew-panel.mjs', 'panel.mjs', 'backend.mjs', 'crew-titles.mjs', 'crew-host.mjs', 'crew-compact.mjs', 'crew-cli.mjs', 'crew-executors.mjs', 'crew-subfeatures.mjs', 'state.mjs', 'tools/feature.mjs', 'skill/crew/subfeatures.md',
                'skill/crew/SKILL.md', 'skill/crew/host-panel.md', 'skill/crew/stages.md') +
                @($manifest.icon) + @($manifest.screenshots)
            foreach ($file in $files) {
                $entry = $archive.CreateEntry($file)
                $entry.LastWriteTime = $timestamp
                $sourceFile = [IO.File]::OpenRead((Join-Path $project $file))
                try {
                    $target = $entry.Open()
                    try { $sourceFile.CopyTo($target) } finally { $target.Dispose() }
                } finally { $sourceFile.Dispose() }
            }
            $styleEntry = $archive.CreateEntry('desktop.css')
            $styleEntry.LastWriteTime = $timestamp
            $style = [IO.StreamWriter]::new($styleEntry.Open())
            try {
                $style.WriteLine([IO.File]::ReadAllText((Join-Path $project 'desktop.css')))
                $style.Write([IO.File]::ReadAllText((Join-Path $project 'crew.css')))
            } finally { $style.Dispose() }
            # Codex Desktop loads a classic script. Web imports the same renderer as ESM.
            $panel = [IO.File]::ReadAllText((Join-Path $project 'panel.mjs')).Replace('export function activatePanel(', 'function activatePanel(')
            $desktop = [IO.File]::ReadAllText((Join-Path $project 'desktop.js'))
            $desktopEntry = $archive.CreateEntry('desktop.js')
            $desktopEntry.LastWriteTime = $timestamp
            $writer = [IO.StreamWriter]::new($desktopEntry.Open())
            try { $writer.Write("(() => {`n$panel`n$desktop`n})();`n") } finally { $writer.Dispose() }
        } finally {
            $archive.Dispose()
        }
        Move-Item -LiteralPath $pendingZip -Destination $zip -Force
        return $zip
    } finally {
        if (Test-Path -LiteralPath $pendingZip) { Remove-Item -LiteralPath $pendingZip }
    }
}

function Invoke-ExtensionAction($Action, $InputObject) {
    $body = $InputObject | ConvertTo-Json -Depth 6 -Compress
    Invoke-RestMethod -Uri "$api/$Action" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 30
}

if ($BuildOnly) { New-ExtensionArchive; return }

$listing = Invoke-RestMethod -Uri $api -TimeoutSec 10
$zip = New-ExtensionArchive
if ($CliPath) {
    if (-not (Test-Path -LiteralPath $CliPath -PathType Leaf)) { throw 'Check the path passed to -CliPath.' }
    $dataRoot = if ($env:CODEXHOST_DATA_DIR) { $env:CODEXHOST_DATA_DIR } else { Join-Path ([Environment]::GetFolderPath('UserProfile')) '.codexhost' }
    $dataDirectory = Join-Path $dataRoot ('host-extension-data/' + $manifest.id)
    $configPath = Join-Path $dataDirectory 'host-cli.json'
    New-Item -ItemType Directory -Path $dataDirectory -Force | Out-Null
    $configuration = if (Test-Path -LiteralPath $configPath) { Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json -AsHashtable } else { @{} }
    $configuration.executable = (Resolve-Path -LiteralPath $CliPath).Path
    if ($env:CODEXHOST_CLI_NODE_PATH) { $configuration.node = $env:CODEXHOST_CLI_NODE_PATH }
    [IO.File]::WriteAllText($configPath, ($configuration | ConvertTo-Json -Compress))
}

$source = @{ type = 'zip'; base64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($zip)) }
$existing = $listing.extensions | Where-Object id -eq $manifest.id
if ($existing) {
    if ($existing.state -ne 'valid') { throw 'The installed Crew package is invalid.' }
    $installed = Invoke-ExtensionAction update @{ id = $manifest.id; source = $source; expectedDigest = $existing.digest; expectedActivationId = $existing.activationId }
} else {
    $installed = Invoke-ExtensionAction install @{ source = $source }
}
if ($installed.manifest.id -ne $manifest.id -or $installed.manifest.version -ne $manifest.version) { throw 'Host returned a different Crew package version.' }

$listing = Invoke-RestMethod -Uri $api -TimeoutSec 10
$current = $listing.extensions | Where-Object id -eq $manifest.id
if (-not $current.enabled) {
    $result = Invoke-ExtensionAction enable @{ id = $manifest.id; expectedRevision = $listing.configuration.revision }
    if ($result.state -ne 'saved') { throw 'Host could not save the extension state.' }
}
$listing = Invoke-RestMethod -Uri $api -TimeoutSec 10
$current = $listing.extensions | Where-Object id -eq $manifest.id
if (-not $current.enabled -or $current.backendState -eq 'failed') { throw ('Crew did not start. ' + $current.backendError) }
[pscustomobject]@{ Id = $current.id; Version = $current.manifest.version; Enabled = $current.enabled; Backend = $current.backendState; Archive = $zip }
