export interface Player {
  id: number;
  playerName: string;
  teamName: string;
  score: number;
  seed: number | undefined;
  pronouns: string;
  isLosersBracket: boolean;
  startId: string;
  teammates: Teammate[] | undefined;
  xHandle: string;
}

export interface Commentator {
  id: number;
  commentatorName: string;
  xHandle: string;
  teamName: string;
}

export interface UpdateData {
  players: Player[];
  commentators: Commentator[];
  gameInfo: GameInfo;
  startGGUri: string | undefined;
}

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId: string;
}

export interface GameInfo {
  title: string;
  round: string;
}

export interface GameData {
  name: string;
  data: string;
  width: number;
}

export interface QueuedPlayer {
  name: string;
  teamName: string;
  isResolved: boolean;
}

export interface QueuedMatch {
  id: string;
  players: [QueuedPlayer, QueuedPlayer];
  game: string;
}

export type TournamentOwner = "ruby" | "browser" | "manual";

export type QueueManagerStatus =
  | "initializing"
  | "playing"
  | "waiting_entrants"
  | "waiting_reset"
  | "empty"
  | "blocked"
  | "submitting"
  | "advancing";

export interface TournamentOwnership {
  owner: TournamentOwner;
  generation: string;
  updatedAt: string;
}

export interface BrowserSubmissionIntent {
  setId: string;
  winnerId: string;
  loserId: string;
  winnerScore: number;
  loserScore: number;
  grandFinalReset: boolean;
  resetContext?: GrandFinalResetContext | null;
  createdAt: string;
  confirmedAt?: string;
}

export interface TournamentOperation {
  id: string;
  owner: "ruby" | "browser";
  generation: string;
  startedAt: string;
  submission?: BrowserSubmissionIntent;
}

export interface QueueManagerState {
  tournamentId: string;
  tournamentUrl: string;
  streamName: string;
  currentSetId: string;
  lastGameId: string;
  queueOrder?: string[];
  submittedSetIds?: string[];
  status: QueueManagerStatus;
  grandFinalReset: boolean;
  activationId?: string;
}

export interface GrandFinalResetContext {
  tournamentId: string;
  phaseGroupId: string;
  submittedSetId: string;
  players: [Player, Player];
}

export interface SubmittedGame {
  winnerId: string;
  gameNum: number;
}

export interface PendingSubmission {
  id: string;
  setId: string;
  tournamentId: string;
  tournamentUrl: string;
  streamName: string;
  winnerId: string;
  loserId: string;
  winnerScore: number;
  loserScore: number;
  players: [Player, Player];
  gameData: SubmittedGame[];
  grandFinalReset: boolean;
  needsReset: boolean;
  phaseGroupId: string;
  gameId: string;
  createdAt: string;
}

export interface ConfirmedSubmission {
  id: string;
  setId: string;
  winnerId: string;
  winnerScore: number;
  loserScore: number;
  confirmedAt: string;
}

export interface Scoreboard {
  players: [Player, Player];
  commentators: Commentator[];
  gameInfo: GameInfo;
  scoreboardName: string;
  streamUrl: string;
  isTeams: boolean;
  startGGUri: string | undefined;

  tournamentOwnership?: TournamentOwnership;
  tournamentOperation?: TournamentOperation;
  suspendedQueueManager?: QueueManagerState;
  queueManager?: QueueManagerState;
  grandFinalResetContext?: GrandFinalResetContext;
  pendingSubmission?: PendingSubmission;
  lastSubmission?: ConfirmedSubmission;
}

export interface ScoreboardConfiguration {
  scoreboardName: string;
  streamUrl: string;
  isTeams: boolean;
}

export interface ScoreboardContext {
  scoreboardId: string;
  tournamentUrl: string;
  streamName: string;
  owner: TournamentOwner | null;
  ownershipGeneration: string;
  tournamentId: string;
  currentSetId: string;
  activationId: string;
  entrantIds: string[];
}

export interface Teammate {
  name: string;
  isEliminated: boolean;
}

export interface Scoreboards {
  startGGUri: string;
  scoreboards: Scoreboard[];
}

export interface ScoreboardsSimple {
  scoreboardName: string;
  id: string;
}

export interface Queue {
  streamName: string;
  queue: QueuedMatch[];
}