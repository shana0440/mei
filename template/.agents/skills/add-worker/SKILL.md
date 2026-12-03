---
name: add-worker
description: Add or change a named worker who does one job. Use when the user asks to add, hire, change, pause or resume a worker.
---

# Add worker

Use mei's MCP tools for staffing. A named worker inherits a job's settings except where it overrides them.

1. Use settings to pick an existing job. If none fits, follow the add-job skill first.
2. Settle the name and differences from the job. Ask about what the conversation leaves open. Required tags replace the job's tags, so retain every tag still needed. Tags can split cards among workers of one job, such as project/mei and project/web. Model and take-from columns also replace the job's; instructions append to it.
3. Use save_team to save the worker with only its overrides. Validation precedes saving and application. To change an existing worker, start from its raw entry in settings.workers and explicitly replace it with the complete revised definition, preserving omitted inherited fields and worker-only instructions. Use worker and workers for resolved status, not replacement definitions. Changes apply on its next card.
4. Open the saved `workers/<name>.toml` in mei's home. Rewrite every string that contains `\n` as a `"""` multi-line string with real line breaks, as in `jobs/developer.toml`. No `\n` may remain. Then use reload.
5. Use worker and board to inspect the result. Tell the user what you saved, which card the worker started, which others it can take, and which still have nobody to take them.

Use pause_worker to pause or resume taking new cards. Pausing leaves held work running. Use stop_worker only when the user wants to interrupt it; killing skips its graceful handoff.
