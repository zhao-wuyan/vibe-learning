# Vibe Learning

想学什么，写一句话。AI 回答你的时候，会一边讲一边把背后的道理画成一张图：有哪几样东西、它们怎么连、背后是哪条规律。看懂了图，你就能自己往下推。

它在你自己的电脑上运行（支持 Mac、Windows 和 Linux），原生支持 **OMP（oh-my-pi）插件** 并兼容 **Claude Code**。

![首页：写一句想学的](docs/images/home.png)

![一步步翻的图：每页出一个变化，讲它的话就画在旁边](docs/images/step.png)

![翻到最后，整张图连起来](docs/images/answer.png)

## 能做什么

- **每个回答一张 AI 自己画的图**。图上写真名字（术语），每个跟一句大白话。讲的是有先后的事，图会一页一页翻：每页出一个变化，讲它的那句话就画在旁边，像老师在白板上边讲边画。
- **哪段没看懂，选中它接着问**。问答挂在旁边的备注里，备注还能展开成一整页，里面再选中再问。
- **记着你一路是怎么问下来的**。左边的目录、顶上的地图，重点的页可以标颜色。
- **复述**：想看看自己是不是真懂了，用自己的话讲一遍。AI 把你讲的画出来，和正确的对比，改掉想错的地方。改好的图可以收进首页的「思维模型」。
- **都在你自己的电脑上**：学习记录存在本机，提问默认走本机 OMP（也支持切换到 Claude Code），可在网页设置页 `/_settings/` 自由配置角色、模型、思考力度与工具模式。

## 安装

### 方式 A：作为 OMP（oh-my-pi）插件一键安装（推荐）

已安装 [OMP](https://github.com/can1357/oh-my-pi) 时，终端一行命令直接安装：

```bash
omp plugin install https://github.com/zhao-wuyan/vibe-learning/releases/download/omp-latest/vibe-learning-omp.tgz
```

装好后在 OMP 里直接用：
- `/vibe-learning` — 打开首页
- `/vibe-learning 想学的内容` — 新建课题并在浏览器开始回答
- `/vibe-learning --here [想学的内容]` — 把当前 OMP 工作区自动带入 `sources`，结合当前代码库画图讲解
- `/vibe-learning settings` — 打开网页设置页（`/_settings/`）
- `/vibe-learning status` / `/vibe-learning stop` — 查看状态 / 关闭后台服务

### 方式 B：Claude Code Skill 或桌面快捷方式安装

需要一台 Mac、Windows 或 Linux 电脑（含无桌面服务器 / WSL），装好 OMP 或 [Claude Code](https://claude.com/claude-code) 任一工具。

**方法一（推荐）**：打开 Claude Code，把这句话发给它：

```
帮我安装 Vibe Learning：https://github.com/zhao-wuyan/vibe-learning
```

一两分钟就装好。有图形桌面时浏览器会自己打开首页、生成「Vibe Learning」图标；无桌面 Linux 会自动在后台起好服务并提示访问地址。

**方法二**：在终端里粘贴下面对应系统的那一行，按回车：

Mac / Linux（终端）：

```bash
curl -fsSL https://raw.githubusercontent.com/zhao-wuyan/vibe-learning/main/install.sh | bash
```

Windows（PowerShell，不需要 WSL 或管理员权限）：

```powershell
irm https://raw.githubusercontent.com/zhao-wuyan/vibe-learning/main/install.ps1 | iex
```

### 给 Claude 看：帮用户安装时照这个做

1. 按用户的系统运行对应的安装命令：
   - Mac / Linux：`curl -fsSL https://raw.githubusercontent.com/zhao-wuyan/vibe-learning/main/install.sh | bash`
   - Windows（PowerShell）：`irm https://raw.githubusercontent.com/zhao-wuyan/vibe-learning/main/install.ps1 | iex`
   它们会确认装了 Claude Code，把程序放到 `~/.claude/skills/vibe-learning/`（同时是一个 skill，以后用户打 `/vibe-learning` 就能用），没有 18 版以上的 Node 就下载一份只给它用的（放在 `~/.vibe-learning/_node/`），再生成图标和快捷方式（Mac 放「应用程序」和桌面，Windows 放开始菜单和桌面，Linux 有桌面时放应用菜单和桌面、无桌面自动跳过），最后拉起服务。不需要管理员权限。
2. 中途出错，照报错的话处理。多半是网络：上 GitHub 或 nodejs.org 要开代理的，请用户打开代理再运行一次。
3. 跑完，把最后「装好了」那一段原样转告用户。

## 怎么用

- **打开**：在 OMP 里打 `/vibe-learning`（或直接对 OMP 说「用 Vibe Learning 学 XX」），点桌面/开始菜单/应用菜单里的「Vibe Learning」图标，无桌面 Linux 运行 `node ~/.claude/skills/vibe-learning/serve.mjs`，或在 Claude Code 里打 `/vibe-learning`。
- **虚拟局域网访问**：
  - **EasyTier（零配置）**：服务启动时自动检测本机 EasyTier 虚拟网卡（如 `et_*`、`easytier*`）并只在对应的虚拟 IP 上额外监听、自动信任对应网段（不会暴露到局域网 Wi-Fi 或公网）；关闭自动识别可在 `~/.vibe-learning/settings.json` 写 `{"autoTrustEasyTier": false}`。
  - **其他虚拟局域网（Tailscale / ZeroTier / WireGuard）或反代**：在 `~/.vibe-learning/settings.json` 里配置 `host` 和 `trustedHosts`（支持 CIDR 网段、具体 IP 和 `*.域名`，也可用环境变量 `VIBE_LEARNING_HOST`、`VIBE_LEARNING_TRUSTED_HOSTS`）：
    ```json
    {
      "host": "0.0.0.0",
      "trustedHosts": ["100.64.0.0/10", "*.ts.net"]
    }
    ```
    无桌面 Linux 也可以直接走 SSH 端口转发：`ssh -L 4178:127.0.0.1:4178 <用户>@<服务器>`。
- **学**：在首页写一句想学的东西，按回车。有先后的事，图会分几页，点「下一步」往下翻。
- **追问**：哪一段没看懂，用鼠标选中它，点「追问」。
- **设置**：点首页右上角或学习页顶栏的设置图标进入 `/_settings/`，切换后端（`auto`/`omp`/`claude`）、为「回答」和「后台开题」分别选 OMP 角色或具体模型、调思考力度、切工具/联网模式或修改学习者画像。
- **复述**：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍。

## 要知道的

- **花的是你本机 OMP 或 Claude Code 的额度**。可以在 `/_settings/` 分别为「回答」和「后台开题」选不同的 OMP 角色（默认 `@default` 和 `@smol`）或具体模型，也支持随时切到 Claude Code；画图与格式遵循依赖较强模型，不建议把思考力度调到 `low` 以下。
- **学习记录**存在 `~/.vibe-learning/`，只在你的电脑上；网页设置只写进 `~/.vibe-learning/settings.json` 与 `profile.json`，绝不修改 `~/.omp/agent/config.yml`。
- **AI 能碰什么**：默认（`learn` 模式）能上网查资料、读项目文件夹和 `sources` 路径、只往项目的 `files/` 里写、禁止执行命令（OMP 下由内置 `omp-guard.mjs` 强制拦截）；可在 `/_settings/` 切到仅本地只读（`local`）或纯问答（`none`）。想让它读电脑上别的文件，可以在**本机浏览器**的 `/_settings/` 勾选「允许读取整台电脑的文件（`readAnywhere`）」（局域网访问默认锁定只读）。
- 支持 Mac、Windows 和 Linux（含无桌面服务器），页面和回答都是中文。

## 更新和卸载

- **OMP 插件更新**：重新运行 `omp plugin install https://github.com/zhao-wuyan/vibe-learning/releases/download/omp-latest/vibe-learning-omp.tgz`（或 `omp plugin upgrade`）。学习记录不动。
- **OMP 插件卸载**：运行 `omp plugin uninstall vibe-learning`（先执行 `/vibe-learning stop` 停掉后台服务）。
- **Claude Code / 桌面脚本方式**：在 Claude Code 里说「更新 Vibe Learning」或「卸载 Vibe Learning」，也可以重新运行对应系统的安装命令。

## 想用 Codex 或别的 AI

目前已原生支持 **OMP（oh-my-pi）**（可接入 OMP 配置的所有模型与供应商）并保留 **Claude Code** 备用。整个程序只有一处在调用 AI 命令行：`serve.mjs` 里的 `startAgent()`。想再接入 Codex 或别的命令行 AI，把这个仓库交给你的 AI，让它先读 `AGENTS.md` 的「换成别的 AI」，照着扩展就行。

## 它是怎么运转的

```
浏览器里的页面（首页 / 学习页 / 设置页） ⇄ serve.mjs（本机服务，127.0.0.1:4178） ⇄ omp -p（默认优先，带 omp-guard.mjs 沙箱） / claude -p（备用）
                                              │
                                       ~/.vibe-learning/<项目>/：问答、资料
                                       ~/.vibe-learning/settings.json、profile.json
```

页面把问题和这一页的来龙去脉发给本机的小服务，小服务调用你电脑上的 OMP（或 Claude Code），回答边写边传回页面，页面边收边画。回答的格式和画图的规矩在 `answer-spec.md`，设计为什么是现在这样在 `docs/design.md`，改它之前先读 `AGENTS.md`。

## 协议

[MIT](LICENSE)。页面用到的开源库（marked、DOMPurify、KaTeX）和它们的协议见 [`vendor/`](vendor/README.md)。
