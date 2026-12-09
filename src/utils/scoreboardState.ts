import type {
  Commentator,
  Player,
  Scoreboard,
  ScoreboardContext,
  ScoreboardsSimple,
  Teammate,
} from "./types";

export const normalizeScore = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.floor(value));
};

export const isRecord = (
  value: unknown,
): value is Record<string, unknown> => {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
};

export const serializeFirebaseData = <T>(value: T): T => {
  return JSON.parse(JSON.stringify(value)) as T;
};

export const normalizeCollection = <T>(value: unknown): T[] => {
  if (Array.isArray(value)) {
    return value.filter(
      (entry): entry is T => entry !== null && entry !== undefined,
    );
  }

  if (!isRecord(value)) {
    return [];
  }

  const keys = Object.keys(value);

  if (keys.every((key) => /^\d+$/.test(key))) {
    return keys
      .sort((left, right) => Number(left) - Number(right))
      .map((key) => value[key])
      .filter(
        (entry): entry is T =>
          entry !== null && entry !== undefined,
      );
  }

  return Object.values(value).filter(
    (entry): entry is T =>
      entry !== null && entry !== undefined,
  );
};

const normalizeTeammates = (
  value: unknown,
): Teammate[] => {
  return normalizeCollection<Teammate>(value)
    .filter(isRecord)
    .map((teammate) => ({
      name:
        typeof teammate.name === "string"
          ? teammate.name
          : "",

      isEliminated: teammate.isEliminated === true,
    }));
};

export const normalizePlayer = (
  value: unknown,
  index: number,
): Player => {
  if (!isRecord(value)) {
    throw new Error("Invalid scoreboard player.");
  }

  return {
    ...value,

    id:
      typeof value.id === "number"
        ? value.id
        : index + 1,

    playerName:
      typeof value.playerName === "string"
        ? value.playerName
        : "",

    teamName:
      typeof value.teamName === "string"
        ? value.teamName
        : "",

    score: normalizeScore(value.score),

    seed:
      typeof value.seed === "number"
        ? value.seed
        : undefined,

    pronouns:
      typeof value.pronouns === "string"
        ? value.pronouns
        : "",

    isLosersBracket:
      value.isLosersBracket === true,

    startId:
      typeof value.startId === "string" ||
      typeof value.startId === "number"
        ? String(value.startId)
        : "",

    teammates: normalizeTeammates(
      value.teammates,
    ),

    xHandle:
      typeof value.xHandle === "string"
        ? value.xHandle
        : "",
  };
};

export const normalizePlayers = (
  value: unknown,
): [Player, Player] => {
  let entries: unknown[];

  if (Array.isArray(value)) {
    entries = value;
  } else if (
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    "0" in value &&
    "1" in value
  ) {
    entries = [value["0"], value["1"]];
  } else {
    entries = [];
  }

  if (
    entries.length !== 2 ||
    !isRecord(entries[0]) ||
    !isRecord(entries[1])
  ) {
    throw new Error(
      "Scoreboard must contain two valid players.",
    );
  }

  return [
    normalizePlayer(entries[0], 0),
    normalizePlayer(entries[1], 1),
  ];
};

export const normalizeCommentators = (
  value: unknown,
): Commentator[] => {
  return normalizeCollection<unknown>(value)
    .filter(isRecord)
    .map((commentator, index) => ({
      ...commentator,

      id:
        typeof commentator.id === "number"
          ? commentator.id
          : index + 1,

      commentatorName:
        typeof commentator.commentatorName === "string"
          ? commentator.commentatorName
          : "",

      teamName:
        typeof commentator.teamName === "string"
          ? commentator.teamName
          : "",

      xHandle:
        typeof commentator.xHandle === "string"
          ? commentator.xHandle
          : "",
    }));
};

export const normalizeScoreboard = (
  value: unknown,
): Scoreboard => {
  if (!isRecord(value)) {
    throw new Error(
      "Unable to retrieve scoreboard.",
    );
  }

  const gameInfo = isRecord(value.gameInfo)
    ? value.gameInfo
    : {};

  return {
    ...(value as unknown as Scoreboard),

    players: normalizePlayers(
      value.players,
    ),

    commentators: normalizeCommentators(
      value.commentators,
    ),

    scoreboardName:
      typeof value.scoreboardName === "string"
        ? value.scoreboardName
        : "",

    streamUrl:
      typeof value.streamUrl === "string"
        ? value.streamUrl
        : "",

    isTeams: value.isTeams === true,

    startGGUri:
      typeof value.startGGUri === "string"
        ? value.startGGUri
        : "",

    gameInfo: {
      ...gameInfo,

      title:
        typeof gameInfo.title === "string"
          ? gameInfo.title
          : "sf6",

      round:
        typeof gameInfo.round === "string"
          ? gameInfo.round
          : "",
    },
  };
};

export const normalizeScoreboardList = (
  value: unknown,
): ScoreboardsSimple[] => {
  if (!isRecord(value)) {
    return [];
  }

  return Object.entries(value)
    .filter(
      ([, scoreboard]) =>
        isRecord(scoreboard),
    )
    .map(([id, scoreboard]) => {
      const entry = scoreboard as Record<
        string,
        unknown
      >;

      return {
        id,

        scoreboardName:
          typeof entry.scoreboardName === "string"
            ? entry.scoreboardName
            : id,
      };
    });
};

export const captureScoreboardContext = (
  scoreboardId: string,
  scoreboard: Scoreboard,
): ScoreboardContext => {
  const ownership = scoreboard.tournamentOwnership;
  const manager = scoreboard.queueManager;

  return {
    scoreboardId,

    tournamentUrl:
      scoreboard.startGGUri?.trim() ?? "",

    streamName:
      scoreboard.streamUrl.trim(),

    owner:
      ownership?.owner ?? null,

    ownershipGeneration:
      ownership?.generation ?? "",

    tournamentId:
      manager?.tournamentId ?? "",

    currentSetId:
      manager?.currentSetId ?? "",

    activationId:
      manager?.activationId ?? "",

    entrantIds: scoreboard.players.map(
      (player) => player.startId,
    ),
  };
};

export const sameScoreboardContext = (
  left: ScoreboardContext,
  right: ScoreboardContext,
): boolean => {
  return (
    left.scoreboardId === right.scoreboardId &&
    left.tournamentUrl === right.tournamentUrl &&
    left.streamName === right.streamName &&
    left.owner === right.owner &&
    left.ownershipGeneration === right.ownershipGeneration &&
    left.tournamentId === right.tournamentId &&
    left.currentSetId === right.currentSetId &&
    left.activationId === right.activationId &&
    left.entrantIds.length === right.entrantIds.length &&
    left.entrantIds.every(
      (id, index) => id === right.entrantIds[index],
    )
  );
};

export const assertScoreboardContext = (
  expected: ScoreboardContext,
  scoreboard: Scoreboard,
): void => {
  const current = captureScoreboardContext(
    expected.scoreboardId,
    scoreboard,
  );

  if (!sameScoreboardContext(expected, current)) {
    throw new Error(
      "The scoreboard match has changed. " +
      "Refresh before making another adjustment.",
    );
  }
};

export const assertNoPendingSubmission = (
  scoreboard: Scoreboard,
): void => {
  if (scoreboard.pendingSubmission) {
    throw new Error(
      "Tournament controls are locked while " +
      "a result is awaiting confirmation.",
    );
  }
};

export const effectiveTournamentOwner = (
  scoreboard: Scoreboard,
): "ruby" | "browser" | "manual" | null => {
  const ownership = scoreboard.tournamentOwnership;

  if (!ownership) {
    return scoreboard.queueManager
      ? "ruby"
      : "browser";
  }

  if (
    !ownership.generation ||
    !["ruby", "browser", "manual"].includes(
      ownership.owner,
    )
  ) {
    return null;
  }

  return ownership.owner;
};

export const assertBrowserOperation = (
  scoreboard: Scoreboard,
  operationId: string,
): void => {
  const operation =
    scoreboard.tournamentOperation;

  if (
    effectiveTournamentOwner(scoreboard) !== "browser" ||
    !operationId ||
    !operation ||
    operation.id !== operationId ||
    operation.owner !== "browser" ||
    operation.generation !==
      scoreboard.tournamentOwnership?.generation
  ) {
    throw new Error(
      "The browser no longer owns this tournament operation.",
    );
  }
};

export const assertNoBrowserOperation = (
  scoreboard: Scoreboard,
): void => {
  if (
    scoreboard.tournamentOperation &&
    scoreboard.tournamentOperation.owner !== "ruby"
  ) {
    throw new Error(
      "A browser tournament operation is active.",
    );
  }
};
