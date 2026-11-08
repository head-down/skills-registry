# dashboard（T12 定稿）

- 输入：只读全局站点元数据目录的 `status.json`（`~/.codebuddy/.skills/status.json`），不读 `state.json`、不读中心仓、不联网。
- 输出：`-o <path>` 必填，不提供默认路径；缺 `-o` 抛 `UsageError`（退出 2）。父目录不存在时自动创建。
- 页面：单文件 HTML，样式内联；无 `<script>` / `<link>` / `http(s)` 外链，断网可看。所有文本（技能名、原因、上游字段）一律 HTML 转义。
- 确定性：不读当前时间，生成时间取自 `status.json` 的 `generated_at`；同一输入重复生成字节一致。
- 内容：顶部构建 sha 与生成时间；`summary` 的十个生命周期计数加 orphans；技能按生命周期分组列出 name / scope / status / version / upstream / pinned / drift_files；库存异常与 declined 分表；告警三档（declined 静默、普通 orphan 按站点一行计数、shadowed 与 zombie 逐条点名）。
- `status.json` 缺失或不是合法 JSON：抛 `CliError`（退出 1），提示先运行 `skills status`，不打印堆栈。
- 可选字段缺失按空态渲染，不崩；未知生命周期词不进分组。
