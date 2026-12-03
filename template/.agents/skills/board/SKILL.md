---
name: board
description: Hand work to the task board, where mei's workers do it, and put the user's answers on its cards. Use when the user asks for work to be done, such as a change to code or a document, or answers a question from a card.
---

# Board

mei's home is three levels up from this file's directory. Paths below are relative to it.

Write cards without knowing who takes them. The board delegates the work; staffing is a separate, explicit request. Use mei's MCP tools.

1. Use board for columns, descriptions and cards, and tags for tags in use.
2. Write a self-contained description: whoever takes it sees the card and comments, never this conversation or your memory. Include:
   - what to do and what done looks like;
   - where the work happens: a Path from PROJECTS.md, or starting files and links;
   - user preferences, constraints, and relevant lessons from memory/ and notebooks/.
3. Use add_card with every fitting tag. Let it use the first column unless another column's description fits better.
4. If nobody can take the card, do the work yourself when possible, comment what you did and move_card to the finished-work column. Otherwise tell the user it waits with nobody to take it.
5. Answer immediately with the card's number, title and what you put in it, then end your turn: the work goes on without you.

Use card to read comments, history and linked sessions.

## Answers

A card in ATTENTION needs the user's decision or had a failed turn. When the user answers:

1. Use comment to put their answer on the card in their words.
2. Use move_card to return it to the column the last worker took it from, which mei named when you asked, unless the user wants it elsewhere.
3. Tell the user their answer is on the card.
