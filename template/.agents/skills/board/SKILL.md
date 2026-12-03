---
name: board
description: Route requested project work to a capable worker or handle it directly when none fits. Use for code or document tasks and answers to questions from cards. Handle ordinary questions, routine bookkeeping and mei configuration directly with their relevant skills.
---

# Board

mei's home is three levels up from this file's directory. Paths below are relative to it.

Use mei's MCP tools. Classify work by what it actually requires: `coding` means writing, changing or debugging code. Tags describe the task, never a way to make unrelated work eligible.

1. Use workers to read the effective capabilities, instructions, required tags, columns and availability. Use board for columns and existing cards, and tags for tags in use.
2. Choose delegation only when an unpaused worker's capabilities genuinely fit the task and its truthful tags match that worker's requirements in the intended column. A suitable worker holding a card is busy: its new work can queue. When none fits, do the work yourself when possible. If blocked, explain the concrete missing permission, information or capability; staffing is a separate user request.
3. For delegation, write a self-contained description: whoever takes it sees the card and comments, never this conversation or your memory. Include:
   - what to do and what done looks like;
   - where the work happens: a Path from PROJECTS.md, or starting files and links;
   - user preferences, constraints, and relevant lessons from memory/ and notebooks/.
4. Use add_card with truthful tags and `suitableWorkers`: the names of the workers you judged genuinely suitable in step 2. Only these workers may claim the card in the chosen column, even if the roster changes while it waits; downstream columns use their normal job selectors. Let it use the first column unless another column's description fits better. Check its action:
   - `delegated`: tell the user the card's number, title and scope, then end your turn. Busy workers take queued work later.
   - `handle_directly`: no card was created. Do the work yourself when possible. Keep the same truthful classification rather than retrying with worker-qualifying tags or asking the user to add workers.

Use card to read comments, history and linked sessions.

## Answers

A card in ATTENTION needs the user's decision or had a failed turn. When the user answers:

1. Use comment to put their answer on the card in their words.
2. Use move_card to return it to the column the last worker took it from, which mei named when you asked, unless the user wants it elsewhere.
3. Tell the user their answer is on the card.
