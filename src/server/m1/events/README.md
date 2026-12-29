# M1 项目会话与只读工位

M1.5 默认自动发现桌面会话，详见[工作记录与可见范围](../../../../docs/m1.md)。下文仅介绍可选的项目 Hooks 和手动看板。按 **Tab** 选择启动目录房间里的空工位即可配置。

## 开启和撤销 Hooks

1. 在办公室打开所选项目的主工位，选择 CLI，主动启用项目 Hooks。Codex 使用项目的 `.codex/hooks.json`，Antigravity 使用 `.agents/hooks.json`。两者分别启用。命令引用本机 Node、办公室脚本和项目数据目录的绝对路径，别把个人配置提交到仓库。
2. 重新启动 CLI，按自己的判断在 `/hooks` 检查配置并完成信任流程。Windows 版本针对 Codex 的 PowerShell 和 Antigravity 的 cmd.exe。办公室用 `agy --no-server` 隔离工位的环境变量。
3. 在该项目中触发正常工具调用。主工位需要本次启动的标记和根会话的 SessionStart 事件才能关联。切换会话后旧工位绑定会释放。Antigravity 缺少根会话字段时显示「未关联」，后续事件提供明确的根会话标识后再关联。办公室外启动的 CLI 只提供活动状态。已打开的会话可能需要重启才会加载配置。

**原配置会保留。** 如提示已有配置，打开 `%USERPROFILE%\.agent-office\m1\` 下当前项目对应的目录。办公室运行时，该目录的 `hooks-m1.json` 中的 `project` 标明项目。检查同目录的 `codex-hooks.json` 或 `agy-hooks.json` 合并建议。Codex 将建议中各事件的匹配组逐项追加到已有的 `hooks` 下，Antigravity 将 `office-m1` 条目加入已有对象。相同条目只保留一份。建议文件也不会被覆盖，移动办公室后请检查旧路径。配置目录为链接时拒绝写入。

要停用，删除 Codex 的办公室命令组或 Antigravity 的 `office-m1` 条目，再重启 CLI。仅当整个文件都是本次生成且未添加其他配置时才删除文件。关闭办公室会停止接收事件，保留项目设置。

## 关联当前项目的 Swarm

在已授权的本机 Swarm 会话里取得该运行的实时看板链接（`board` 的 `live` 视图），在办公室粘贴完整链接。只接受本机回环地址和原始看板路径，拒绝跳转。将链接视为私密凭证。每次只关联一个看板，取消关联、服务退出或看板失效即停止刷新。若提示连接断开，请重新取得有效的授权链接并再次粘贴。

此适配器针对 Swarm 2.3.1 和带有 `node:sqlite` 的 Node 版本（本机验证使用 Node 24）。看板接口未返回项目路径，因此仅用本机 `CODEX_HOME/swarm/boards.sqlite` 的运行编号和项目路径做只读匹配。未匹配则不显示。只请求看板数据，跳过消息流，约每 1.5 秒更新一次。显示成员名、短标签、至多三个任务编号、状态和时间。有协调人依据时显示团队状态和看板更新时间。看板工位不接受终端输入。

## 数据边界

Hooks 只接收所选目录内的活动。会话标识经摘要处理，Codex 按 `session_id` 和 `agent_id` 归组，Antigravity 按 `rootConversationId` 和 `conversationId` 归组。缺少父级字段时沿用已确认的关系，否则保持独立。保留最多 128 条会话近况，5 分钟无新事件后移除。超过 2 MiB 的单个钩子输入会跳过。这两个可选适配器不记录提示词、工具参数、工具返回内容、看板正文或授权链接，不修改全局 CLI 设置。

参考 [Codex Hooks](https://developers.openai.com/codex/hooks/) 和 [Antigravity Hooks](https://antigravity.google/docs/hooks.md)。
