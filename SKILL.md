---
name: vibe-learning
description: 打开 Vibe Learning：一个在本机网页里学东西的小程序，问一句，AI 边讲边画一张图讲给你听。用户说「/vibe-learning」「打开 Vibe Learning」「打开学习页」「我想学 X」「用 Vibe Learning 学 X」「Vibe Learning 怎么用」「更新 Vibe Learning」「让 Vibe Learning 能读我电脑上的文件」「Vibe Learning 打不开 / 报错」「卸载 Vibe Learning」时使用。
---

# Vibe Learning

这个目录同时是 **OMP（oh-my-pi）原生插件**（`package.json` 的 `omp.extensions` 指向 `omp-extension.mjs`，可用 `omp plugin link .` 或 `omp plugin install` 安装）与 **Claude Code skill**（`~/.claude/skills/vibe-learning`）。学是在浏览器的网页里学，OMP / Claude Code 负责打开、建题、更新和修问题。跟用户说话用中文、用大白话，不讲技术细节，除非他问。

在 OMP 里可以直接用斜杠命令：
- `/vibe-learning`：打开首页
- `/vibe-learning 想学的内容`：直接建课题并在浏览器开始回答
- `/vibe-learning --here [想学的内容]`：把当前 OMP 工作区目录自动带入新课题的 `sources`，让网页 AI 结合当前代码库画图讲解
- `/vibe-learning settings`：打开网页设置页（`/_settings/`）
- `/vibe-learning status` / `/vibe-learning stop`：查看状态 / 关闭后台服务

下面的命令里，`$VL` 指这个文件夹。

## 打开

- **Mac**：

```bash
open -a "Vibe Learning"
```

- **Windows / Linux**：

```bash
node "$VL/serve.mjs"
```

它会在后台开好本机服务（默认 `http://127.0.0.1:4178`，如果本机运行了 EasyTier 会同时在 EasyTier 虚拟 IP 上监听并自动信任对应网段），有桌面时再在浏览器里打开首页；无桌面 Linux 会直接打印访问地址。找不到应用或快捷方式时，运行 `node "$VL/setup.mjs"` 重新生成图标并拉起服务（没有 `node` 命令，Mac/Linux 用 `~/.vibe-learning/_node/bin/node`，Windows 用 `~/.vibe-learning/_node/node.exe`）。

打开以后，用一两句话告诉他首页在浏览器里开好了。他是第一次用、或者问怎么用，照下面「怎么用」讲给他。

## 我想学 X

先照「打开」把服务开起来，等 `http://127.0.0.1:4178/__vl` 有回应，再替他开一个项目（`<他的原话>` 照原样放进 JSON）：

- **Mac**：

```bash
curl -s --noproxy '*' -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:4178' -d '{"q":"<他的原话>"}' http://127.0.0.1:4178/api/new
```

拿到 `slug` 后运行 `open "http://127.0.0.1:4178/<slug>/?ask=<他的原话，URL 编码>"`。

- **Windows（PowerShell）**：

用 `ConvertTo-Json` 编码原话再 `Invoke-RestMethod` 发到 `http://127.0.0.1:4178/api/new`（带 `Origin: http://127.0.0.1:4178`），拿到 `slug` 后用 `Start-Process` 打开 `http://127.0.0.1:4178/<slug>/?ask=<URL 编码后的原话>`。

页面会自己开始回答这句话。告诉他回答在浏览器里。

## 怎么用（讲给他听）

- 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
- 哪一段没看懂，用鼠标选中它，点「追问」，问答会挂在旁边；还能在旁边接着追问，或者点开成一整页。
- 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把他讲的画出来、帮他改对。改好的图能收进首页的「思维模型」。
- 点首页右上角或学习页顶栏的设置图标（`/_settings/`），可以切换 AI 后端（默认自动：OMP 优先，未装 OMP 回退 Claude Code）、分别为「回答」和「后台开题」选 OMP 角色（如 `@default` / `@smol` / `@slow`）或具体模型、调思考力度、切工具/联网模式、改学习者画像。
- 用的是他自己本机 OMP 或 Claude Code 的登录和额度。学习记录只存在这台电脑的 `~/.vibe-learning/` 里。

## 更新

- **Mac / Linux**：`bash "$VL/install.sh"`
- **Windows（PowerShell）**：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$VL/install.ps1"`

会下载最新版、重新做图标、重启服务，学习记录不动。跑完把最后那段「装好了」的话照着告诉他。

## 让它能读电脑上的文件

页面上的 AI 默认只读得到每个学习项目自己的文件夹和 `sources` 里的路径。他想让它讲自己电脑上的代码、软件、设置时，先用一句话说清：打开以后它能读这台电脑上的所有文件；它也会上网查资料，网页里万一藏着骗 AI 的话，可能被骗去读私人文件。他同意了，可以在本机浏览器打开 `/_settings/` 勾选「允许读取整台电脑的文件」，或者在 `~/.vibe-learning/settings.json` 里写 `{"readAnywhere": true}`，下一次提问起生效。想关掉，取消勾选或删掉这一项。

## 出问题

- **点图标没反应、首页打不开**：运行 `node "$VL/serve.mjs"` 看它说什么；日志在 `~/.vibe-learning/server.log`。端口被占了，告诉他是哪个程序占的。
- **页面上说「找不到可用的 AI CLI」**：先确认终端里 `omp` 或 `claude` 能否运行，或在 `/_settings/` 切换到已安装的后端（也可以用 `VIBE_LEARNING_OMP` / `VIBE_LEARNING_CLAUDE` 指定可执行文件完整路径，再运行 `node "$VL/setup.mjs"` 刷新图标）。
- **页面上说「没有登录」**：在终端运行 `omp login` 或 `claude`，照提示登录。
- **页面上说「连不上 AI 服务」**：先看终端里的 `omp` / `claude` 能不能用。上网要开代理的话，打开代理并重启服务（`node "$VL/serve.mjs" stop` 再打开）。
- **用量到上限**：等额度恢复，或在 `/_settings/` 换一个模型/角色。

## 卸载

先 `node "$VL/serve.mjs" stop`，再删掉快捷方式和程序：
- **Mac**：删掉「应用程序」里的 `Vibe Learning.app`、桌面上的「Vibe Learning」快捷方式和 `$VL` 这个文件夹。
- **Windows**：删掉桌面和开始菜单里的 `Vibe Learning.lnk`、`%LOCALAPPDATA%\Vibe Learning` 和 `$VL` 这个文件夹。
- **Linux**：删掉 `~/.local/share/applications/vibe-learning.desktop`、`~/Desktop/Vibe Learning.desktop`、`~/.local/share/vibe-learning` 和 `$VL` 这个文件夹。

学习记录在 `~/.vibe-learning/`，要不要删问他。

## 改它

想改页面、回答的样子，或者换成别的 AI，在 `$VL` 里开一个 Claude Code 会话，先读 `AGENTS.md`。
