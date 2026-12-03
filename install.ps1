# Vibe Learning：安装，或者更新到最新（Windows）。
#
#   irm https://raw.githubusercontent.com/zhao-wuyan/vibe-learning/main/install.ps1 | iex
#
# 做的事：
#   1. 确认这台电脑上装了 Claude Code
#   2. 把程序放到 ~/.claude/skills/vibe-learning/（它同时是一个 Claude Code skill，打 /vibe-learning 就能用）
#   3. 找一个 18 版以上的 Node；没有就下载官方的一份，只放在 ~/.vibe-learning/_node/，不动系统
#   4. 运行 setup.mjs：生成启动入口、开始菜单和桌面快捷方式、打开首页
# 学习记录在 ~/.vibe-learning/，更新时不动。
#
# 测试用的环境变量（平时不用）：VIBE_LEARNING_SOURCE（从本地文件夹装，不下载）、VIBE_LEARNING_DIR（装到哪）、
# VIBE_LEARNING_HOME（数据目录）、VIBE_LEARNING_APP_DIR、VIBE_LEARNING_DESKTOP、VIBE_LEARNING_START_MENU、
# VIBE_LEARNING_NO_OPEN、VIBE_LEARNING_NODE_DOWNLOAD、VIBE_LEARNING_CLAUDE
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# 整个脚本包在函数里：用 irm … | iex 运行时先读完整个脚本再执行
function Install-VibeLearning {
  $repo = 'zhao-wuyan/vibe-learning'
  $branch = 'main'
  $dir = if ($env:VIBE_LEARNING_DIR) { $env:VIBE_LEARNING_DIR } else { Join-Path $HOME '.claude\skills\vibe-learning' }
  $data = if ($env:VIBE_LEARNING_HOME) { $env:VIBE_LEARNING_HOME } else { Join-Path $HOME '.vibe-learning' }
  $nodeMajor = 22

  function Write-Step([string]$msg) { Write-Host "`n▶ $msg" }
  function Fail([string]$msg) { Write-Error "✗ 没装好：$msg" -ErrorAction Stop }

  # PowerShell 5.1 默认可能未启用 TLS 1.2
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

  # ---------- 1. Claude Code ----------
  Write-Step '检查 Claude Code'
  $claude = ''
  if ($env:VIBE_LEARNING_CLAUDE) {
    if (Test-Path -LiteralPath $env:VIBE_LEARNING_CLAUDE -PathType Leaf) { $claude = $env:VIBE_LEARNING_CLAUDE }
  } else {
    $cmd = Get-Command claude.exe -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command claude.cmd -ErrorAction SilentlyContinue }
    if ($cmd) { $claude = $cmd.Source }
    $fallbacks = @(
      (Join-Path $HOME '.local\bin\claude.exe'),
      (Join-Path $HOME '.claude\local\claude.exe'),
      $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\claude\claude.exe' }),
      $(if ($env:APPDATA) { Join-Path $env:APPDATA 'npm\claude.cmd' })
    ) | Where-Object { $_ }
    foreach ($c in $fallbacks) {
      if (-not $claude -and (Test-Path -LiteralPath $c -PathType Leaf)) { $claude = $c }
    }
  }
  if (-not $claude) {
    Fail '这台电脑上找不到 Claude Code。先装好它并登录（https://claude.com/claude-code），再运行一次。'
  }
  $claudeDir = Split-Path -Parent $claude
  if (($env:Path -split ';') -notcontains $claudeDir) { $env:Path = "$claudeDir;$env:Path" }
  Write-Host "  找到了：$claude"

  # ---------- 2. 程序 ----------
  Write-Step '下载 Vibe Learning'
  $parentDir = Split-Path -Parent $dir
  if ($parentDir) { New-Item -ItemType Directory -Force -Path $parentDir | Out-Null }
  if ((Test-Path -LiteralPath $dir) -and -not (Test-Path -LiteralPath (Join-Path $dir 'serve.mjs'))) {
    Fail "$dir 已经有别的东西了（不是 Vibe Learning）。挪走它再运行一次。"
  }

  function Sync-Source([string]$src, [string]$dst) {
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    $shouldSkip = { param($item) ($item.PSIsContainer -and $item.Name.StartsWith('.')) -or @('local', 'node_modules') -contains $item.Name }
    $srcResolved = (Resolve-Path -LiteralPath $src).Path
    $dstResolved = (Resolve-Path -LiteralPath $dst).Path
    if ($srcResolved.TrimEnd('\') -ieq $dstResolved.TrimEnd('\')) { return }
    # 清掉目标里已删除的旧文件（保留 local 和隐藏目录如 .git）
    Get-ChildItem -LiteralPath $dst -Force | Where-Object { -not (& $shouldSkip $_) } | ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Recurse -Force
    }
    Get-ChildItem -LiteralPath $src -Force | Where-Object { -not (& $shouldSkip $_) } | ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $dst $_.Name) -Recurse -Force
    }
  }

  $gitCmd = Get-Command git -ErrorAction SilentlyContinue
  if ($env:VIBE_LEARNING_SOURCE) {
    if (-not (Test-Path -LiteralPath (Join-Path $env:VIBE_LEARNING_SOURCE 'serve.mjs'))) {
      Fail "VIBE_LEARNING_SOURCE 里找不到 serve.mjs：$env:VIBE_LEARNING_SOURCE"
    }
    Sync-Source $env:VIBE_LEARNING_SOURCE $dir
    Write-Host "  从 $env:VIBE_LEARNING_SOURCE 复制好了"
  } elseif ((Test-Path -LiteralPath (Join-Path $dir '.git')) -and $gitCmd) {
    & git -C $dir pull --ff-only --quiet
    if ($LASTEXITCODE -ne 0) {
      Fail "$dir 里的文件改过，没法自动更新。用 git 自己合并一下，或者删掉这个文件夹再装。"
    }
    Write-Host '  更新好了'
  } elseif (-not (Test-Path -LiteralPath $dir) -and $gitCmd) {
    & git clone --quiet --depth 1 -b $branch "https://github.com/$repo.git" $dir
    if ($LASTEXITCODE -ne 0) {
      Fail '下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。'
    }
    Write-Host '  下载好了'
  } else {
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('vl-dl-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
      $zip = Join-Path $tmp 'src.zip'
      try {
        Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$repo/zip/refs/heads/$branch" -OutFile $zip
      } catch {
        Fail '下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。'
      }
      Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
      $src = Get-ChildItem -LiteralPath $tmp -Directory | Select-Object -First 1
      if (-not $src -or -not (Test-Path -LiteralPath (Join-Path $src.FullName 'serve.mjs'))) {
        Fail '下载下来的东西不对。'
      }
      Sync-Source $src.FullName $dir
      Write-Host '  下载好了'
    } finally {
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  # ---------- 3. Node ----------
  Write-Step '检查 Node'
  function Test-Node([string]$exe) {
    if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { return $false }
    try {
      $v = (& $exe -v 2>$null)
      return ($LASTEXITCODE -eq 0 -and $v -match '^v(\d+)\.' -and [int]$Matches[1] -ge 18)
    } catch { return $false }
  }

  $node = ''
  if (-not $env:VIBE_LEARNING_NODE_DOWNLOAD) {
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCmd) { $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue }
    $nodeCandidates = @(
      (Join-Path $data '_node\node.exe'),
      $(if ($nodeCmd) { $nodeCmd.Source }),
      (Join-Path ($env:ProgramFiles) 'nodejs\node.exe')
    ) | Where-Object { $_ }
    foreach ($n in $nodeCandidates) {
      if (-not $node -and (Test-Node $n)) { $node = $n }
    }
  }

  if (-not $node) {
    $arch = switch ($env:PROCESSOR_ARCHITECTURE) {
      'ARM64' { 'arm64' }
      'AMD64' { 'x64' }
      default {
        if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { Fail "不支持这台电脑的架构：$env:PROCESSOR_ARCHITECTURE" }
      }
    }
    $tmpN = Join-Path ([IO.Path]::GetTempPath()) ('vl-node-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmpN | Out-Null
    $got = ''
    try {
      foreach ($base in @("https://nodejs.org/dist/latest-v$nodeMajor.x", "https://npmmirror.com/mirrors/node/latest-v$nodeMajor.x")) {
        $hostName = ([Uri]$base).Host
        Write-Host "  没有合适的 Node，从 $hostName 下载一份（只给 Vibe Learning 用）"
        try {
          $sums = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri "$base/SHASUMS256.txt").Content
        } catch { continue }
        $match = [Regex]::Match($sums, "(?m)^([0-9a-fA-F]{64})\s+(node-v[^\s]+-win-$arch\.zip)\s*$")
        if (-not $match.Success) { continue }
        $want = $match.Groups[1].Value.ToLowerInvariant()
        $file = $match.Groups[2].Value
        $dstZip = Join-Path $tmpN $file
        try {
          Invoke-WebRequest -UseBasicParsing -TimeoutSec 900 -Uri "$base/$file" -OutFile $dstZip
        } catch { continue }
        $actual = (Get-FileHash -LiteralPath $dstZip -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $want) {
          Write-Host '  校验码对不上，换一个源'
          continue
        }
        $got = $dstZip
        break
      }
      if (-not $got) {
        Fail 'Node 下载失败，看看网络。也可以自己从 https://nodejs.org 装好 Node，再运行一次。'
      }
      $extract = Join-Path $tmpN 'extract'
      Expand-Archive -LiteralPath $got -DestinationPath $extract -Force
      $inner = Get-ChildItem -LiteralPath $extract -Directory | Select-Object -First 1
      if (-not $inner -or -not (Test-Path -LiteralPath (Join-Path $inner.FullName 'node.exe'))) {
        Fail '解压出来的 Node 不完整。'
      }
      $nodeDir = Join-Path $data '_node'
      if (Test-Path -LiteralPath $nodeDir) { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
      New-Item -ItemType Directory -Force -Path $data | Out-Null
      Copy-Item -LiteralPath $inner.FullName -Destination $nodeDir -Recurse -Force
      $node = Join-Path $nodeDir 'node.exe'
      if (-not (Test-Node $node)) { Fail "Node 装上了却运行不了：$node" }
    } finally {
      Remove-Item -LiteralPath $tmpN -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  $nodeVer = (& $node -v)
  Write-Host "  用这个：$node（$nodeVer）"

  # ---------- 4. 图标、快捷方式、打开 ----------
  Write-Step '生成启动入口，打开首页'
  & $node (Join-Path $dir 'setup.mjs')
  if ($LASTEXITCODE -ne 0) {
    Fail '安装未完成，请按上面的提示处理。'
  }
}

Install-VibeLearning
