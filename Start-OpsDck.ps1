param(
    [ValidateRange(1, 65535)][int]$Port = 4317,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$url = "http://127.0.0.1:$Port"

function Test-OpsDckReady {
    # Require both the app's session format and its page. Never follow a redirect.
    try {
        $options = @{ UseBasicParsing = $true; TimeoutSec = 2; MaximumRedirection = 0 }
        $session = Invoke-RestMethod -Uri "$url/api/session" @options
        if ($session.token -cnotmatch '^[a-zA-Z0-9_-]{43}$') { return $false }
        $page = Invoke-WebRequest -Uri "$url/" @options
        return $page.StatusCode -eq 200 -and $page.Content -match '<title>\s*OpsDck\b'
    } catch {
        return $false
    }
}

function Open-OpsDck {
    Write-Host "OpsDck is ready at $url/"
    if (-not $NoBrowser) {
        try { Start-Process -FilePath "$url/" }
        catch { Write-Warning "Could not start a browser. Open $url/ manually." }
    }
}

function Test-OpsDckBuildNeeded {
    if (-not (Test-Path -LiteralPath 'dist\index.html' -PathType Leaf)) { return $true }
    if (-not (Test-Path -LiteralPath 'dist\assets' -PathType Container)) { return $true }
    $built = (Get-Item -LiteralPath 'dist\index.html').LastWriteTimeUtc
    $inputs = Get-Item -LiteralPath 'index.html', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'vite.config.mjs', 'src', 'public'
    $inputs += Get-ChildItem -LiteralPath 'src', 'public' -Recurse -Force
    return [bool]($inputs | Where-Object { $_.LastWriteTimeUtc -gt $built } | Select-Object -First 1)
}

function Add-OpsDckRuntimeFallback {
    if ((Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue) -and
        (Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue)) { return }

    # Explorer may lack the Node/pnpm PATH entries available in Codex.
    # Only use the installed runtime for this process, after normal PATH entries.
    try {
        $runtime = Get-AppxPackage -Name 'OpenAI.CodexPrimaryRuntime*' |
            Where-Object { $_.PackageFamilyName -like 'OpenAI.CodexPrimaryRuntime*_3k8sg7r9htsxt' -and $_.Status -eq 'Ok' } |
            Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
        if ($runtime) {
            $deps = Join-Path $runtime.InstallLocation 'dependencies'
            $env:Path += ";$deps\node\bin;$deps\bin\fallback"
        }
    } catch {
        # Appx is optional. Missing tool errors are handled by the checks below.
    }
}

$server = $null
$originalPath = $env:Path
Push-Location -LiteralPath $PSScriptRoot
try {
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try {
        $probe.ExclusiveAddressUse = $true
        $probe.Start()
    } catch {
        if (Test-OpsDckReady) {
            Open-OpsDck
            return
        }
        throw "Port $Port is unavailable. Stop the other service or run OpsDck.cmd -Port 4318."
    } finally {
        $probe.Stop()
    }

    Add-OpsDckRuntimeFallback
    $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Path
    if (-not $node) { throw 'Install Node.js 22.13 or newer and add it to PATH.' }
    $version = & $node -p 'process.versions.node'
    if ($LASTEXITCODE -ne 0 -or [version]$version -lt [version]'22.13.0') {
        throw 'OpsDck requires Node.js 22.13 or newer. Check node --version and PATH.'
    }
    $pnpm = (Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Path
    if (-not $pnpm) { throw 'Install pnpm and add it to PATH, then restart the launcher.' }
    if (-not (Test-Path -LiteralPath 'node_modules' -PathType Container)) {
        Write-Host 'Installing locked dependencies...'
        & $pnpm install --frozen-lockfile
        if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed. Check pnpm and the registry connection.' }
    }
    if (Test-OpsDckBuildNeeded) {
        Write-Host 'Building OpsDck...'
        & $pnpm build
        if ($LASTEXITCODE -ne 0) { throw 'Build failed. Check the errors above and retry pnpm build.' }
    }

    # Keep Node attached to this console. Only this launcher's own child is stopped.
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $node
    $info.Arguments = 'server/index.mjs'
    $info.WorkingDirectory = $PSScriptRoot
    $info.UseShellExecute = $false
    $info.EnvironmentVariables['PORT'] = [string]$Port
    $server = [Diagnostics.Process]::Start($info)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        if ($server.WaitForExit(200)) { throw "Server exited with code $($server.ExitCode). See the error above." }
        if ([DateTime]::UtcNow -gt $deadline) { throw "OpsDck did not become ready. Check port $Port and run pnpm build." }
    } until (Test-OpsDckReady)
    Open-OpsDck
    Write-Host 'Keep this window open. Press Ctrl+C or close it to stop OpsDck.'
    while (-not $server.WaitForExit(500)) {}
    if ($server.ExitCode -ne 0) { throw "Server stopped with code $($server.ExitCode)." }
} catch {
    [Console]::Error.WriteLine("OpsDck: $($_.Exception.Message)")
    exit 1
} finally {
    $env:Path = $originalPath
    if ($server) {
        if (-not $server.HasExited) { $server.Kill() }
        $server.Dispose()
    }
    Pop-Location
}
