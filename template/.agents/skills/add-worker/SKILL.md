---
name: add-worker
description: Add or change a worker in workers/, a named agent such as Bob the developer who does one job from jobs/. Use when the user asks to add, hire, change, pause or resume a worker.
---

# Add worker

mei's home is three levels up from this file's directory. Paths below are relative to it.

A worker is `workers/<name>.toml`, named in lowercase after the worker, like `bob`. It does one job from `jobs/` and takes the job's settings, except those it sets itself.

1. Pick the job from `jobs/`. When none fits, add one first, following the add-job skill.
2. Settle the name and how the worker differs from its job. Ask the user for what the conversation leaves open. A worker can set:
   - `requires_tags`, which replaces the job's, so list the job's tags it still needs too. Narrowing the tags is how workers of one job split the cards, such as `project/mei` for one and `project/web` for another.
   - `takes_from` or `model`, which replace the job's.
   - `instructions`, which are added after the job's.
3. Write the file with the job and only the settings that differ:

   ```toml
   job = "developer"
   requires_tags = ["ready-for-agent", "project/mei"]
   instructions = "Prefer small commits."
   ```

4. Run `mei reload`. When it reports an error, fix the file and reload again until it succeeds.
5. Run `mei worker show <name>` and `mei board`. Show the user the file, the card the worker started on after the reload, if any, the other cards it could take, and the cards marked "no worker can take it" that are left.

To change a worker, edit its file and reload; the change applies from its next card. `mei worker pause <name>` stops a worker taking new cards, and `mei worker resume <name>` lets it take them again.
