# 来源与改动

改编自 [mattpocock/skills](https://github.com/mattpocock/skills) 的 teach（MIT），锁定 v1.3.2。上游原版只讲教学法，本版本是教学仓工程化后的形态，与 drill 配套使用。

## 相对上游改了什么

- 新增 PROGRESS.md 作为唯一活状态：每会话开头读、边读边剪，禁写历史与理由
- 新增「Writing discipline (分型)」：活状态进 PROGRESS.md，演练过程进 ./drill-records/ + MASTER.md
- 验收问答在教学校验里发生时，收尾必须按 drill 流程补台账（会话文件 + INDEX.md 一行 + MASTER.md 状态）
- 「教学纠错是不变量」：用户对怎么教的纠正，当轮写进 NOTES.md
- 收工闸门 bash check-all.sh：check-notes.py / gen-index.py --check / check-terms.sh / check-lessons.py
- 4 个 *-FORMAT.md 全部改过

## 与上游 teach 的分工

teach（上游原版）不依赖 drill，也不假设工作区有台账与闸门；teach-for-drill 假设两者都在。二者互不替代。
