# The task board lives in mei's SQLite database

Workers coordinate through a board of cards that mei stores in its own SQLite database, next to the inbox, and serves through the daemon socket and CLI. Mei, not an external tracker, has to enforce the rules that keep workers safe: one worker per card, moves allowed by `board.toml`, and no second worker starting while an interrupted one may still be running. Those rules are easier to keep inside one transaction in the database mei already owns than across a second store.

## Considered Options

- **Beads** (`bd`): the closest match, with atomic claims, labels, custom statuses and a JSON CLI. It brings a separate Dolt database and CLI lifecycle, its unclaim resets a card to `open` rather than to a chosen column with a summary, and mei would still have to supervise worker processes itself.
- **BullMQ** (Redis) and **pg-boss** (PostgreSQL or PGlite): job queues that give atomic claims, but not cards, columns or tags, and each adds a storage stack.
- **Vibe Kanban**: a full agent workspace application with its own UI, not a component, and its README announces it is sunsetting.
