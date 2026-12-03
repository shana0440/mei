---
name: background
description: Run a task when the user explicitly requests an independent background run or work or a reminder at a later time; watch scripts that run longer than a few minutes. Immediate project work follows board routing regardless of duration.
---

# Background

For immediate project work, follow the board skill first: delegate to a suitable worker or do the fallback in this conversation, regardless of duration. Background runs are for an explicit request for an independent run or later work. Use watch below for long scripts within direct work.

A background task runs once, as a new session in this session's role and folder. Its result becomes an assistant reply in the originating conversation. Use mei's MCP tools; they carry this run's session and folder automatically.

1. Write a self-contained prompt: the background session sees neither this conversation nor your memory. Include the task, sources, names, files, constraints and expected result.
2. Use the background tool. For later work, resolve the user's time in their local timezone and pass its Unix timestamp in milliseconds. For a literal reminder with no agent run, set say. For several finite times, add one task per time; for indefinite repetition, follow the schedule skill instead.
3. Tell the user what will run and when, and that mei will record the result in the conversation.

## Long scripts

Use the watch tool for scripts that run longer than a few minutes, such as training a model or processing many large files. It runs the command with `sh -c` in this run's folder with no time limit, records output, and survives daemon restarts. When it ends, mei wakes this conversation with its exit status and output tail. Check whether it did what was intended; if not, fix it and watch it again. Report the outcome to the user.

Never leave a process running when your turn ends (`&`, `nohup`, `setsid`): nobody would notice it fail or finish. Tell the user when mei starts watching and that the follow-up will be recorded in the conversation.

Use tasks to inspect queued and running work, and cancel to drop a waiting task or stop running work. Tasks exceeding the configured background timeout stop and report their error.
