---
name: schedule
description: Add, change, disable or remove a scheduled job. Use when the user asks for something to run on its own at a time or on an interval.
---

# Schedule

mei's home is three levels up from this file's directory. Paths below are relative to it. Use mei's MCP tools for schedule configuration.

1. Pick the kind of job:
   - Command for work a script can do alone: fetching, filtering, checking, formatting.
   - Prompt for judgment, writing or agent tools.
   - Both when a script fetches data and an agent judges it. Command stdout becomes the prompt's `{{output}}`.
2. Prepare the files:
   - Write scripts in scripts/, make them executable and run them once from the home. Print the result to stdout; fail non-zero with a reason on stderr. MEI_LAST_RUN is the last success as a UTC timestamp, or never.
   - Write prompts in prompts/<name>.md. Available substitutions are `{{now}}`, `{{last_run}}`, `{{sessions_dir}}` and, with a command, `{{output}}`. Other substitutions fail the run.
3. Use settings to choose a role whose use fits the prompt. Use a specific model only when the user requests one.
4. Use schedule to save the definition. Its schema describes timing and settings; it validates before saving and applies immediately. For an existing schedule, inspect schedules first and explicitly replace it with the complete revised definition.
5. Use run_schedule to check it, then status for the result. Commands run immediately; agent work queues until after your answer. Report your own script check separately from a queued agent check.
6. Tell the user what runs, when, which role you chose and why, and what you verified.

Use schedules to inspect definitions and next firing times. Use schedule to disable, enable or remove a definition. After removal, delete its script or prompt only if nothing else uses it.
