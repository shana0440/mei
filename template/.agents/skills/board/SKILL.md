---
name: board
description: Hand work to the task board, where mei's workers do it, and put the user's answers on its cards. Use when the user asks for work to be done, such as a change to code or a document, or answers a question from a card.
---

# Board

mei's home is three levels up from this file's directory. Paths below are relative to it.

The task board holds work as cards, in columns. mei hands each card to whoever does that work; you write the card and leave the work to the board.

1. Run `mei board` for the columns, their descriptions and the cards on them, and `mei board tags` for the tags in use.
2. Write the card so it stands alone: whoever takes it sees the card and its comments, never this conversation or your memory. The description holds:
   - what to do and what done looks like;
   - where the work happens: a `Path` from `PROJECTS.md`, or the files and links it starts from;
   - what you know the user needs: their preferences and constraints, and lessons from earlier tasks in `memory/` and the notebooks.
3. Add it with the bash tool:

   ```sh
   mei board add "<title>" --description "<description>" --tag <tag> --tag <tag>
   ```

   Give it every tag from `mei board tags` that fits the work. It goes to the first column; add `--column <name>` when another column's description fits the card better.
4. When mei answers that no worker can take the card, nobody will start it. Do the work yourself when you can, then comment what you did with `mei board comment <card> "<text>"` and move the card to the column for finished work with `mei board move <card> <column>`. Otherwise tell the user the card waits on the board with nobody to take it.
5. Answer the user right away with the card's number, its title and what you put in it, and end your turn: the work goes on without you.

`mei board show <card>` shows a card with its comments and history.

## Answers

A card waits in the attention column, named in `board.toml`, when a worker needs the user's answer or its turn went wrong, and mei has you ask the user. When the user answers:

1. Comment the answer on the card in the user's words: `mei board comment <card> "<answer>"`.
2. Move the card back to the column the last worker took it from, which mei named when you asked, unless the user wants it elsewhere: `mei board move <card> <column>`. The card goes back to work.
3. Tell the user their answer is on the card.
