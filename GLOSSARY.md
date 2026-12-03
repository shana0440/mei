# mei

mei connects a user's conversations to delegated work. These terms distinguish conversation handling from the proposed worker workflow.

## Language

**Conversation owner**:
The agent responsible for the user's conversation, including direct answers and coordination of delegated work.

**Role**:
A model selection with a description of the work it suits, used for conversation routing and scheduled prompts. A **Role** is distinct from a **Worker**'s identity and responsibilities.

**Job**:
A reusable kind of work, such as developer or reviewer, defined by a model, instructions, the **Columns** it takes **Tasks** from and the **Tags** it requires.
_Avoid_: Position, role (for this concept)

**Worker**:
A named agent that does one **Job**, optionally overriding its settings and adding its own instructions.
_Avoid_: Sub-agent, employee

**Board**:
The **Columns** and which **Task** sits in each, with the moves between **Columns** that `board.toml` allows.

**Dispatcher**:
The part of mei that puts **Tasks** on the **Board**, moves them, gives a **Worker** a **Claim** on one and applies its **Release**. **Workers** never touch the **Board** directly.

**Task**:
A piece of work represented by one card on the **Board**, with context, a current **Column**, **Tags**, **Comments** and a history of its changes.
_Avoid_: Assignment (as a separate unit of work)

**Comment**:
Information a **Worker** or the user leaves on a **Task** for whoever takes it next, such as a question, an answer or a worktree's path. Comments are kept apart from the **Task**'s history, which records what happened to it.

**Column**:
A user-defined stage in a **Task**'s workflow.

**Tag**:
A user-defined label on a **Task** that can express readiness, required help or other information used by **Worker** eligibility rules.

**Claim**:
A **Worker**'s exclusive responsibility for actively handling a **Task**, lasting until **Release** or safe interruption recovery. A **Task** has at most one active **Claim**, and a **Worker** holds at most one at a time.

**Release**:
The end of a **Worker**'s turn on a **Task**, with a **Handoff** and a destination **Column**. Releasing work does not mean the whole **Task** is complete.

**Handoff**:
The durable summary of a **Task**'s progress, results, blockers and useful next steps, supplemented by its existing comments and resource locations. Every normal **Release** includes a **Handoff**, whether the work is finished, blocked or ready for another **Worker**.

**Retrospective**:
A user-requested or user-approved examination of a **Task**'s history, linked worker sessions and relevant conversation exchanges to propose lessons for future work. Lessons enter the **Conversation owner**'s notebooks only after user approval; **Workers** receive relevant lessons through future **Tasks**, not through shared personal memory.
