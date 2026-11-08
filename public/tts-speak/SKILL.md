---
name: tts-speak
description: 控制本机朗读回答（tts-speak）：朗读最新、重播、停止、上一条/下一条、列表、状态、钉住，会话级静音/教学模式，带稿读（raw），以及改音量、音色、语速、自动播开关。
---

# tts-speak 控制

CodeBuddy 每轮回答结束时，`Stop` hook 把这轮回答落成**待播件**并**自动朗读**（`auto_play` 默认开）。用户提控制诉求时，**由你在这轮执行**。

## 两个正交轴（先判定坏的是哪个，再改）

- **① 出不出声**：`enabled` / `auto_play`（配置）、`teach on`·`mute on`（会话级）。
- **② 念什么**：`read_mode`（`summary` / `speaker` / `raw`）。

一次只动**一个**轴，并说明用户会听到/看到什么变化——两个轴混改会出现「有声无稿 / 有稿无声」，用户无从对号。

## 「带稿读」（用户常说的词）

= 播报**逐字念当轮回答正文**，且该正文**同屏可见**（用户能对着看念的是什么）→ 用 `read_mode=raw`。

**不是 `speaker`**：`speaker` 是「另写一份只播的稿」，与「带稿」相反——稿只活在播报里、屏幕上没有。

**教学场景：用会话级 `tts teach on`**（= 强制 `raw` + 强制自动播，会话结束自动复位）。**不要为此持久改项目 `read_mode`**——`teach on` 已强制 raw；把项目配置也改成 `raw` 会让 raw **漏进非教学会话**（retro / 开发），把整段回答逐字念出来。也不要单独 `teach off` 或单独改 `read_mode`——会把组合拆散。

## 执行命令

用 Bash 工具跑 wrapper，结果打印到 stdout：

```
bash /d/DevelopTools/mine/tts-speak/scripts/tts <命令> --project <项目名>
```

`<项目名>` = 当前工作目录名（如 `flowable-plus`）。

退出码：`0` 成功、`2` 已关闭、`3` 守护未运行。
**完成判据**：命令跑完，且你把它的输出复述给用户。

| 用户说 | 执行 |
|---|---|
| 读 / 再念一遍 / 刚才那条 | `replay`（要最新一条用 `play`） |
| 上一条 / 下一条 | `prev` / `next`，接着 `replay` |
| 停 / 别读了 | `stop`（掐当前） |
| 排查/演示时别读（临时） | `mute on`（本会话静音，会话结束自动恢复；恢复 `mute off`） |
| 长期别自动读 | 改配置 `auto_play=false` |
| 有哪些 | `list` |
| 看稿子 / 念的什么 | `show [id]`（打印当前条播报稿，对照用） |
| 状态 | `status` |
| 没播报 / 听不到 | 先 `status`：有「上次播放 #N …失败」告知即合成失败（网络抖动），`replay` 重播；无告知再查配置与守护 |
| 钉住这条 | `pin` |
| 改了工具代码想生效 | `restart`（重启守护，让守护侧新代码生效） |
| 声音大点 / 小点 | 配置 `volume` |
| 换个声音 | 配置 `voice` |
| 说慢点 / 快点 | 配置 `rate` |
| 只读长回答 | 配置 `auto_play_min_chars` |
| 逐字念、别摘要 / **带稿读** | **教学会话用 `teach on`**（会话级、强制 raw）；非教学要一次性逐字才改配置 `read_mode=raw`。**不用 `speaker`**——那是另写一份只播的稿 |
| 开/关教学朗读（本会话） | `teach on` / `teach off`（查状态 `teach status`） |
| 静音 / 恢复播报（本会话） | `mute on` / `mute off`（查状态 `mute status`） |
| 整个关掉 | 配置 `enabled=false` |

## 改配置

文件 `D:\DevelopTools\mine\tts-speak\.tts-states\<项目名>\config.json`——**按项目**、**改完立即生效**。先 Read 再 Edit。

**完成判据**：JSON 合法，且改的字段正是用户要的那一个。

```json
{ "enabled": true, "voice": "zh-CN-YunxiNeural", "rate": "-10%", "volume": "+50%",
  "auto_play": true, "auto_play_min_chars": 0, "read_mode": "summary" }
```

- `volume`：合成侧音量，上限 `+50%`（edge-tts prosody 到此为止）；要更大得靠 ffmpeg 后级增益，尚未实现。
- `voice`：可选音色见 `README.md`「开关与配置」。
- `rate`：形如 `-20%` / `+20%`。
- `read_mode`：**念什么**。`summary`（默认）= 自动摘要（`🔊 Speaker` 行 → 兜底摘要 → 剥离截断，可能被 LLM 改写）；`speaker` = 只念回答末尾的 `🔊 Speaker:` 行，缺则该条逐字、**绝不调模型**；`raw` = 一律逐字念原文。后两者用于「播报必须与讲解一致」。
  - **缓存**：播报稿按模式分文件落盘（`raw` 用 `summary/<stem>.raw.md`）。换模式后对某条 `play` / `replay` 会按**当前实际模式**重新取稿并重合成，不会误用旧稿。`show` 若取不到当前模式的稿、回退到索引里的旧稿，**会标注回退**——看到标注即说明这条还没按新模式生成过，`replay` 一次即可。
- **教学朗读模式（会话级）**：`tts teach on` 让**本会话**进入教学朗读——**强制逐字（`raw`）**（教学「先总结再读」会与讲解不一致），且**强制自动播**（即便项目 `auto_play=false` 也照常播）。`/teach` 起手自动开；`SessionStart` / `SessionEnd` 会自动复位。详见 `README.md`。

## 边界

- 命令报"守护未运行"（退出码 3）：用户多半刚重开终端、守护还没起——如实告知一句即可。
- 用户想自己动手时的退路：TUI 里按 `!` 再按 `Shift+Tab` 进 local shell。
- 细节见仓库 `README.md` 与 `SPEC.md`。
