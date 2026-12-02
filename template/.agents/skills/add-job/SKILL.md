---
name: add-job
description: Add or change a job in jobs/, a kind of work such as developer or reviewer that workers do. Use when the user asks to add, define or change a job.
---

# Add job

mei's home is three levels up from this file's directory. Paths below are relative to it.

A job is `jobs/<name>.toml`, named after the kind of work, like `developer` or `reviewer`. Workers who do it take cards from the board. They remember nothing between cards: each card they take, they get the job's instructions, the card with its comments, and the instructions of the project they work in.

1. Settle what the job does with a card and when its work on a card is done. Ask the user for what the conversation leaves open.
2. Read `board.toml` and pick the columns the job takes cards from, `takes_from`. Each must move to exactly one column (`moves_to`), where taking a card puts it. When no column fits, show the user the columns and ask how they want the board changed; change `board.toml` only as they say.
3. Pick `requires_tags`, the tags a card needs before this job's workers take it, such as `ready-for-agent`. Run `mei board` to see the tags in use.
4. Pick the model: the model of the role under `[roles]` in `config.toml` whose `use` fits the work, or the model the user names.
5. Write the instructions: how to do the work on a card, where to find the files it needs, what to comment on the card as it goes (a worktree's path, a PR's link), and what the summary for the next worker holds. Leave the choice of the next column to the column descriptions in `board.toml`; the worker sees them when it finishes.
6. Write the file:

   ```toml
   model = "anthropic/claude-opus-5-5"
   takes_from = ["TODO"]
   requires_tags = ["ready-for-agent"]
   instructions = """
   Create a worktree for each card and comment its path.
   Run the project's checks before moving the card on.
   """
   ```

7. Run `mei reload`. When it reports an error, fix the file and reload again until it succeeds.
8. Show the user the file, and say which cards on `mei board` the job's workers could take. A job does nothing without a worker: offer to add one, following the add-worker skill.

To change a job, edit its file and reload; workers use the change from their next card.
