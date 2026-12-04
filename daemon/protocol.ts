import type { CardDetails, CardEdit, CardRequest, Delegation } from "./dispatcher.ts";
import type { ColumnRules } from "./board.ts";
import type { Schedule } from "./config.ts";
import type { BackgroundEvent, InboxEvent } from "./inbox.ts";
import type { JobListing, MarkedColumn, TeamChange, WorkerDetails, WorkerListing, listJobs } from "./jobs.ts";
import type { ScheduleChange } from "./schedules.ts";
import type { ConversationMessage, SummarizedSession } from "./sessions.ts";
import type { Timer } from "./timers.ts";

export type ScheduleListing = Schedule & { dueAt: number | null };

export type Requests = {
  heldCard: { message: { turnToken: string }; reply: { card: CardDetails; allowed: string[] } };
  settings: { message: {}; reply: { roles: import("./config.ts").Role[]; jobs: ReturnType<typeof listJobs> } };
  saveTeam: { message: { change: TeamChange }; reply: { revision: string } };
  deleteJob: { message: { name: string; revision?: string }; reply: {} };
  deleteWorker: { message: { name: string; revision?: string }; reply: {} };
  history: { message: { sessionId?: string }; reply: { messages: ConversationMessage[] } };
  chat: { message: { text: string; debug?: boolean }; reply: { result: string; topic: string } };
  job: { message: { name: string }; reply: { eventId: number } };
  dream: { message: {}; reply: { eventId: number } };
  reset: { message: {}; reply: {} };
  reload: { message: {}; reply: {} };
  listen: { message: { after?: number }; reply: {} };
  status: { message: {}; reply: { events: InboxEvent[]; timers: Timer[]; shortTerm: SummarizedSession[] } };
  schedules: { message: {}; reply: { schedules: ScheduleListing[] } };
  schedule: { message: { change: ScheduleChange }; reply: {} };
  task: {
    message: { text: string; at?: number; say?: boolean; fromSession?: string };
    reply: { eventId: number };
  };
  watch: {
    message: { command: string; folder: string; fromSession?: string };
    reply: { eventId: number };
  };
  tasks: { message: {}; reply: { tasks: BackgroundEvent[]; timeoutMinutes: number } };
  cancel: { message: { eventId: number }; reply: {} };
  board: { message: {}; reply: { columns: MarkedColumn[] } };
  columns: { message: {}; reply: { columns: ColumnRules[] } };
  card: { message: { id: number }; reply: { card: CardDetails } };
  tags: { message: {}; reply: { tags: string[] } };
  addCard: { message: { card: CardRequest }; reply: { id: number; nobodyCanTake: boolean } };
  delegateCard: { message: { card: CardRequest; suitableWorkers: string[] }; reply: Delegation };
  editCard: { message: { edit: CardEdit; turnToken?: string }; reply: {} };
  finishCard: { message: { id: number; to: string; summary: string; turnToken: string }; reply: {} };
  jobs: { message: {}; reply: { jobs: JobListing[] } };
  jobDetails: { message: { name: string }; reply: { job: JobListing } };
  workers: { message: {}; reply: { workers: WorkerListing[] } };
  worker: { message: { name: string }; reply: { worker: WorkerDetails } };
  pauseWorker: { message: { name: string; paused: boolean }; reply: {} };
  stopWorker: { message: { name: string; kill: boolean }; reply: { cardId: number } };
};

export type RefusalReason = "exists" | "missing" | "conflict" | "blocked";

export class Refusal extends Error {
  readonly reason: RefusalReason;

  constructor(reason: RefusalReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export type RequestType = keyof Requests;
export type Message<T extends RequestType> = { type: T } & Requests[T]["message"];
export type Reply<T extends RequestType> = Requests[T]["reply"];
