---
name: add-job
description: Add or change a job, a kind of work such as developer or reviewer that workers do. Use when the user asks to add, define or change a job.
---

# Add job

A job defines reusable work. Workers remember nothing between cards: each turn receives the job's instructions and the card with its comments, and can read project instructions where it works. Use mei's MCP tools for configuration.

1. Settle what the job does and when its work on a card is done. Ask about what the conversation leaves open.
2. Use board to choose the columns it takes from. Each must move to exactly one column, where taking a card puts it. If none fits, ask the user how to change the board; change board.toml only as they say, then use reload.
3. Choose required tags, such as ready-for-agent, using tags to see those in use.
4. Use settings to choose the model of the role whose use fits the work, or the model the user names. It also supplies existing job definitions.
5. Write instructions covering how to work, where to find files, what to comment (worktree paths, PR links), and what belongs in the handoff. Leave destination choice to the board's column descriptions, which workers see.
6. Use save_team to save the job. Its typed schema supplies the settings; validation precedes saving and application. Explicitly replace an existing job only after inspecting it; supply the complete revised definition. Workers use changes on their next card.
7. Open the saved `jobs/<name>.toml` in mei's home. Rewrite every string that contains `\n` as a `"""` multi-line string with real line breaks, as in `jobs/developer.toml`. No `\n` may remain. Then use reload and check the job with settings.
8. Tell the user what you saved and which cards its workers could take. A job does nothing without a worker: offer to add one using the add-worker skill.
