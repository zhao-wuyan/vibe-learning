# Vibe Learning：给维护它的 AI 看

新开一个会话，先读这一页：产品是什么、怎么运转、改东西要守的规矩。在这个目录里开会话，Claude Code 会自动读到它（`CLAUDE.md` 引用了它），Codex 也会读。给人看的说明在 `README.md`；页面和回答为什么是现在这样，在 `docs/design.md`。

**本机如果有 `local/` 文件夹**（不进 git），里面是维护者自己的笔记，先读 `local/NOTES.md`，它补充、也优先于这一页。

学习者用中文，回复也用中文，用大白话，少用缩写和行话。

## 一分钟了解

一个在自己电脑上运行的学习小产品。学习者在首页写一句想学的，AI 回答，每个回答配一张 AI 自己画的图（SVG），帮他在脑子里搭起模型；讲的是有先后的事，这张图分几页亮出来，边讲边画：每页出一个变化，讲它的话就画在图里、挨着它（`answer-spec.md`「一步步翻」）。回答里哪段没懂，选中它接着问，问答挂在旁边的备注里，备注还能展开成整页；左边的目录、顶上的地图记着一路是怎么问下来的。想检查自己懂没懂，点白框右上角的图标开一页复述，用自己的话讲，AI 把他讲的模型画出来、和正确的对比、改正；改好的图可以收进首页的「思维模型」。

```
浏览器里的页面（首页 / 学习页 / 设置页） ⇄ serve.mjs（本机服务，127.0.0.1:4178） ⇄ omp -p（默认优先，带 omp-guard.mjs 沙箱） / claude -p（备用）
                                              │
                                       ~/.vibe-learning/<项目>/：topic.json、data/qa/<id>.json、files/
                                       ~/.vibe-learning/settings.json、profile.json
```

- **装**：Mac / Linux 用 `install.sh`，Windows 用 `install.ps1`，都会把这个文件夹放到 `~/.claude/skills/vibe-learning/`（它本身就是一个 Claude Code skill，`SKILL.md` 在根目录），没有合适的 Node 就下载一份放进 `~/.vibe-learning/_node/`，再运行 `setup.mjs`：生成图标和快捷方式（Mac 放「应用程序」和桌面，Windows 放 `%LOCALAPPDATA%\Vibe Learning`、开始菜单和桌面，Linux 有桌面时放 `~/.local/share/applications/` 和桌面、无桌面自动跳过）、拉起服务。再运行一次安装脚本就是更新。
- **打开**：点「Vibe Learning」图标，或者 `node serve.mjs`，两者一样：服务没开就在后台开起来，再在浏览器里打开首页 `http://127.0.0.1:4178/`。服务一直开到关机。在 Claude Code 里打 `/vibe-learning` 也行（照 `SKILL.md` 打开图标）。
- **开新项目**：首页写一句话 → `POST /api/new` 建好 `<项目>/topic.json`（带 `preparing`）→ 页面跳到 `/<项目>/?ask=<原话>`，自己开始回答这句话。同时服务在后台（`prepareTopic`）照 `topic-spec.md` 让 AI 起标题、写底稿、找资料、想几个接着问的问题，写回 `topic.json`；页面发现它变了，不刷新就换上新标题。
- **提问**：`template.html` 里的 `buildPrompt()` 把材料拼成一条消息：学习者是谁、项目、资料在哪、底稿、`answer-spec.md` 全文、这一页是怎么一路长出来的、这一页最近 5 个问答、是不是在备注卡片里问的、问题本身。发到 `api/ask`，服务用 `runAgent()` 起 `claude -p`（Opus，思考力度 high）。回答是一行一个 JSON（文字块、图块），服务边收边转给页面，页面边收边画，写完存成 `data/qa/<id>.json`。
- **AI 能碰什么**：能上网查；默认只读得到这个项目的文件夹和 `sources` 里写的路径（数据目录的 `settings.json` 里 `readAnywhere: true` 时整台电脑都读得到）；只能往项目的 `files/` 里写；不能运行命令。见 `serve.mjs` 的 `CLAUDE_TOOLS`。
- **页面自己更新**：开着的页面每两秒问一次 `api/rev`。`template.html`、`home.html`、`answer-spec.md` 改了就刷新；`topic.json` 变了就重新取项目信息。

## 换成别的 AI（Codex 等）

只有 `serve.mjs` 的 `startAgent()` 在调 `claude -p`：输入是一段文字（提示词），输出要边写边交出文字（`onDelta`），查资料时报个状态（`onStatus`），最后给出全文。换成别的命令行 AI，改这一个函数，再照 `CLAUDE_TOOLS` 的意思给它同样的权限（能上网、只读项目文件夹、只写 `files/`、不能运行命令）。画图的质量要实际问几个问题看看，回答格式在 `answer-spec.md`。

## 文件

| 文件 | 用途 |
|---|---|
| `omp-extension.mjs` | OMP 原生插件入口（由 `package.json` 的 `omp.extensions` 声明）：注册 `/vibe-learning [想学的内容 | --here | settings | stop | status]` 斜杠命令和 `vibe_learning_open` / `vibe_learning_new` AI 工具 |
| `omp-guard.mjs` | OMP 子进程沙箱守卫扩展（由 `serve.mjs` 通过 `--no-tools --tools <白名单> --trusted-extension` 加载）：在 `tool_call` 阶段拦截越界写/读/URL 与禁用的命令工具。omp 19.2 起 `--no-tools` 不许带扩展，`serve.mjs` 碰到就自动去掉守卫、只留 `--tools` 白名单（路径限制退回提示词约束） |
| `settings.html` | 网页设置页（`/_settings/`）：配置后端（`auto`/`omp`/`claude`）、OMP 回答/开题角色与模型（只读拉取 `omp config get modelRoles --json` 与 `omp models --json`）、思考力度、工具模式、学习者画像与仅本机可改的 `readAnywhere` |
| `SKILL.md` | OMP 与 Claude Code 共用的使用说明与 skill：打开、我想学 X、设置、更新、能读整台电脑、出问题、卸载 |
| `install.sh` | 安装和更新（Mac / Linux）：下载到 `~/.claude/skills/vibe-learning/`、找或下载对应系统便携 Node、运行 `setup.mjs` |
| `install.ps1` | 安装和更新（Windows）：和 `install.sh` 对齐，支持一键远程安装和 `VIBE_LEARNING_SOURCE` 本地安装 |
| `setup.mjs` | 装好以后做的事：检查 Claude Code、生成平台图标和快捷方式（无桌面 Linux 自动跳过图标）、拉起服务并打印用法 |
| `platform.mjs` | 跨平台与网络安全边界：查找 Claude Code（含 Windows `.cmd` shim 解析）、隔离参数检测、连接环境变量白名单、EasyTier 虚拟网卡自动识别、IPv4/IPv6 CIDR 与可信主机校验、打开浏览器、查找 Chrome/Edge、子进程树终止与文件移动重试 |
| `serve.mjs` | 本机服务，也是命令行：`node serve.mjs` 打开首页，`node serve.mjs <项目>` 打开某个项目，`stop` 关掉（先发 `POST /__vl/stop` 优雅清理子进程），`run` 前台运行。首页、开新项目（后台开题）、学习页、存取问答、提问都在这里 |
| `render.mjs` | 现场把 `topic.json` 和回答格式填进 `template.html`；首页的项目列表；检查一个项目的数据格式 |
| `template.html` | 学习页，所有项目共用，不为某个项目改它。AI 画的 SVG 在这里清理（去掉脚本和外部资源、给 id 加前缀）后放进页面 |
| `home.html` | 首页：开新项目、学过的项目、收进来的思维模型 |
| `answer-spec.md` | 回答格式：页面上的 AI 每次都照它答 |
| `topic-spec.md` | 开题：新项目建好后，后台的 AI 照它起标题、写底稿、想接着问的问题 |
| `schema.md` | 数据目录、`topic.json`、`data/qa/` 的格式 |
| `check.mjs` | `node check.mjs <项目目录>`：查数据格式，再用无头 Chrome 打开学习页，宽屏、中等窗口、大屏、手机各一次，把各项交互都点一遍 |
| `e2e.mjs` | `node e2e.mjs <服务地址> <一句话> <截图目录>`：用 Chrome 调试协议按真实时间走一遍「首页写一句话 → 跳进新项目 → 等回答写完」，会真的花一次回答的额度 |
| `mac/make-app.mjs` | `node mac/make-app.mjs [文件夹]`：做「Vibe Learning.app」，点它等于运行 `node serve.mjs`。应用里记着 node、这个文件夹的位置和做的时候的 PATH；每次打开从登录 shell 里取代理设置交给 claude。名字不要改：改了，用户桌面上的快捷方式会失效 |
| `mac/icon.svg`、`mac/icon.icns` | Mac 应用的图标。改了 `icon.svg`，用无头 Chrome 截成 1024 的透明 PNG，`sips` 缩成各个尺寸，`iconutil` 生成 `icon.icns`。图里不要自带阴影，系统会加 |
| `windows/make-app.mjs`、`windows/icon.ico` | Windows 启动入口和图标：在 `%LOCALAPPDATA%\Vibe Learning` 生成带 UTF-8 BOM 的隐藏启动脚本 `Start Vibe Learning.ps1`，并在开始菜单和桌面放 `Vibe Learning.lnk`（启动失败时弹提示框）。`icon.ico` 由 `mac/icon.svg` 生成 |
| `linux/make-app.mjs` | Linux 启动脚本与桌面入口：在 `~/.local/share/vibe-learning/launcher.sh` 生成启动脚本；有桌面环境时在 `~/.local/share/applications/` 和桌面放 `.desktop` 快捷方式（直接复用 `mac/icon.svg`），无桌面环境自动跳过图标 |
| `test/*.test.mjs` | `npm test`：验证 `platform.mjs` 跨平台与虚拟局域网/EasyTier 校验、Linux 启动器、Windows 完整安装/流式问答、`omp-guard.mjs` 沙箱拦截、`omp-extension.mjs` 插件命令/工具，以及 OMP 双后端流式与局域网 `loopback_only` 安全集成测试 |
| `vendor/` | 页面用的开源库（marked、DOMPurify、KaTeX），服务从 `/_vendor/` 发给页面，不从 CDN 取 |
| `docs/design.md` | 设计记录 |
| `docs/learning-science.md` | 设计背后的研究证据 |
| `docs/images/` | `README.md` 里的截图 |

服务固定在 `127.0.0.1:4178`（`VIBE_LEARNING_PORT` 可改），数据目录 `~/.vibe-learning/`（`VIBE_LEARNING_HOME` 可改），见 `schema.md`。`serve.mjs`、`render.mjs`、`platform.mjs`、`omp-guard.mjs` 改过以后再运行 `node serve.mjs`，会自动重启服务；`template.html`、`home.html`、`settings.html`、`answer-spec.md` 改了不用重启，开着的页面几秒内自己刷新。

## 改东西

- 对页面有意见，改 `template.html`；要改回答格式，改 `answer-spec.md`；改了数据结构，同时改 `schema.md`。改完对每个项目跑 `check.mjs`，有新交互就在 `check.mjs` 里加一项检查，并确认改之前的版本过不了这项检查。
- 想要的是少。加功能前先问学习者；页面上不放操作说明类的文字。`docs/design.md` 里记着试过、去掉了的东西。
- 回答格式和发给 AI 的材料里，不写要不要读文件、要不要上网查，让它自己安排。
- 改了 `serve.mjs` 或 `render.mjs`，服务又正开着（`curl --noproxy '*' 127.0.0.1:4178/__vl` 有回应、`code` 和现在的文件对不上），改完重启一次：打开「Vibe Learning」应用（`open -a "Vibe Learning"`），它发现代码变了会自己重启。页面会自己刷新，服务不会。
- 只在本地提交 git，推送前问学习者。提交说明、代码注释、文档会公开，不写学习者个人的事和他的原话。
- 定下来的设计决定，写进 `docs/design.md`，写清原因。

## 数据

- 学习者的问答和资料，不改不删，除非他要求。改数据前先看清 `data/qa/` 里有哪些文件、各是什么时候写的，他可能刚在页面上问过。
- 他对回答不满意（看不懂、太简略、太白话）：先找 `answer-spec.md` 里是哪一条让回答变成这样，改它。要重画已有的回答时，先把项目的 `data/` 和 `topic.json` 复制到数据目录下的 `_backup/<日期时间>-<项目>/`，再按新格式改写 `blocks`，问题和时间不动。
- 重画被备注引用过的回答：别的问答的 `anchor.text` 是在这个回答里选中的原文，页面靠它找位置。重画后要在新回答里挑对应的那一段，改掉 `anchor` 的 `text`、`start`、`end`，再用 `check.mjs` 确认备注还对得上。

## 测试

- 截图只看得到静态画面，滚动、溢出、图有没有画出来靠 `check.mjs`。看效果用无头 Chrome 截图：`"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --screenshot=<文件> --window-size=1500,1000 --virtual-time-budget=6000 <地址>`。
- 要测真实的提问、开题，另起一个服务，用临时的数据目录和端口（`VIBE_LEARNING_HOME=<临时目录> VIBE_LEARNING_PORT=4188 node serve.mjs run`），测完删掉，别动学习者真实的数据。关这个测试服务用 `VIBE_LEARNING_PORT=4188 node serve.mjs stop`，不要用 `pkill -f "serve.mjs run"`：学习者自己的服务也是这条命令，会被一起关掉。
- 测安装：
  - Mac：`VIBE_LEARNING_SOURCE=<本地文件夹> VIBE_LEARNING_DIR=<临时目录>/skill VIBE_LEARNING_HOME=<临时目录>/data VIBE_LEARNING_APP_DIR=<临时目录>/apps VIBE_LEARNING_DESKTOP=<临时目录>/desktop VIBE_LEARNING_NO_OPEN=1 bash install.sh`
  - Windows：设置同样的 `VIBE_LEARNING_SOURCE` / `VIBE_LEARNING_DIR` / `VIBE_LEARNING_HOME` / `VIBE_LEARNING_APP_DIR` / `VIBE_LEARNING_DESKTOP` / `VIBE_LEARNING_START_MENU` / `VIBE_LEARNING_NO_OPEN=1` 后运行 `install.ps1`，或直接跑 `npm test`，不碰真的安装目录、桌面和开始菜单。
- 在 Claude Code 的 Bash 里测服务时，`curl` 加 `--noproxy '*'`，不然本机请求可能被转给代理。


<!-- evolve:instructions:start -->
# Self-Evolving Workflow

**Activation guard**: This section applies only when the `evolve` CLI (`evolve --version`) or host-bundled Evolve plugin tools (such as `evolve_workflow`) are available in the current environment. If neither is available, skip this entire section silently without reporting an error or asking the user to install it.

Use the relevant package in `.evolve/skills/` for project orchestration; commit project-scoped Skill packages so Runs can bind a Git revision. Use `evolve skill workflows show session-run` for Run control and `evolve skill workflows show agent-usage` for delegation.

## Knowledge Gate

- Before project exploration (including `git`, file reads, release, or maintenance actions) and whenever the task scope changes mid-conversation, run `evolve search "<1–3 task keywords>" --mode context` and open governing or truncated hits with `evolve kb get <id|q-N:idx>... --resolved`. Reuse valid bound priors when available; use one Run receipt (`--reads "<run-dir>/knowledge-reads.json"`) and `--session <session-id>` for CLI lookups. Refine irrelevant queries and re-query after repeated failed fixes. Follow project scope; read local + global, write project by default.

## Memory Recording

- Record the first confirmed correction, durable decisions, informative failures and non-obvious verified methods immediately. Search for existing records; use `evolve kb add "<lesson>" --kind episodic --type <type> --scene <step> --session <session-id> --evidence <source-ref>` or update the existing record. Bind real evidence and distinguish verified facts from hypotheses; omit routine requests/progress. Before handoff or compaction confirm important records by `kb get`. See `evolve skill workflows show ew-knowledge` for provenance and standalone tasks.

## Closeout & Self-Evolution

- Before `run complete`, record material knowledge adoption or measured outcomes on the existing Run receipt with `evolve kb feedback` (see session-run). If no knowledge was used, do not fabricate feedback.
- `evolve session complete` freezes evidence and queues candidate extraction; inspect `evolve kb closeouts <session-id>`. Do not repeat harvest while running or between Run steps. Standalone tasks harvest only at explicit or confirmed final wrap-up. See `evolve skill workflows show ew-knowledge` for state-specific recovery.
- New or changed Wiki content and Skill modifications require explicit approval of the target and action. Use governed `kb propose` / `kb apply`, never write `wiki/entries/` or legacy `.workflow/specs/` / `.workflow/knowhow/` directly. Keep candidates pending if approval is absent. `workflow-evolve` is explicit `/workflow-evolve` only, for confirmed Skill/process defects, not ordinary code/test failures.
- For missing memories, CLI/Hook failures, or maintenance, use `evolve kb doctor` and the `ew-knowledge` maintenance route. Do not migrate, bulk-retry, install Hooks or change user-wide settings without authorization.
<!-- evolve:instructions:end -->
