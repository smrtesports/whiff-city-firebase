import {
  get,
  getDatabase,
  onValue,
  push,
  ref,
  runTransaction,
  update,
  type Unsubscribe,
} from "firebase/database";

import { firebase } from "./firebase";

import {
  assertNoPendingSubmission,
  assertNoBrowserOperation,
  assertBrowserOperation,
  effectiveTournamentOwner,
  assertScoreboardContext,
  isRecord,
  normalizeScore,
  normalizeScoreboard,
  normalizeScoreboardList,
  serializeFirebaseData,
} from "./scoreboardState";

import type {
  Commentator,
  Player,
  Scoreboard,
  ScoreboardConfiguration,
  ScoreboardContext,
  ScoreboardsSimple,
} from "./types";

export type PlayerSide = 0 | 1;

export type EditablePlayerField =
  | "playerName"
  | "teamName"
  | "pronouns"
  | "xHandle"
  | "seed";

export type EditableCommentatorField =
  | "commentatorName"
  | "teamName"
  | "xHandle";

export type EditableGameField =
  | "title"
  | "round";

type ErrorHandler = (
  error: Error,
) => void;

type ScoreboardMutation = (
  scoreboard: Scoreboard,
) => Scoreboard;

export interface ScoreboardFieldEdit {
  path: string;
  value: string | number | boolean | null;
}

const database = getDatabase(firebase);

const validateKey = (
  value: string,
): void => {
  if (
    !value ||
    /[.#$\[\]/\x00-\x1F\x7F]/.test(value)
  ) {
    throw new Error(
      "Invalid Firebase database identifier.",
    );
  }
};

const scoreboardReference = (
  scoreboardId: string,
) => {
  validateKey(scoreboardId);

  return ref(
    database,
    `/scoreboards/${scoreboardId}`,
  );
};

const toError = (
  error: unknown,
): Error => {
  return error instanceof Error
    ? error
    : new Error(String(error));
};

const validateSide = (
  side: PlayerSide,
): void => {
  if (side !== 0 && side !== 1) {
    throw new Error("Invalid player side.");
  }
};

export const assertPlayableMatch = (
  scoreboard: Scoreboard,
): void => {
  assertNoPendingSubmission(scoreboard);
  assertNoBrowserOperation(scoreboard);

  const owner =
    effectiveTournamentOwner(scoreboard);

  if (!owner) {
    throw new Error(
      "Invalid tournament ownership.",
    );
  }

  if (owner === "ruby") {
    const manager = scoreboard.queueManager;

    if (
      !manager ||
      manager.status !== "playing" ||
      !manager.currentSetId ||
      manager.tournamentUrl !==
        scoreboard.startGGUri?.trim() ||
      manager.streamName !==
        scoreboard.streamUrl.trim()
    ) {
      throw new Error(
        "No playable tournament match is loaded.",
      );
    }
  }
};

// Read-only operations

export const subscribeScoreboards = (
  onData: (scoreboards: ScoreboardsSimple[]) => void,
  onError: ErrorHandler,
): Unsubscribe => {
  return onValue(
    ref(database, "/scoreboards"),

    (snapshot) => {
      onData(
        normalizeScoreboardList(snapshot.val()),
      );
    },

    (error) => {
      onError(toError(error));
    },
  );
};

export const subscribeScoreboard = (
  scoreboardId: string,
  onData: (scoreboard: Scoreboard | null) => void,
  onError: ErrorHandler,
): Unsubscribe => {
  return onValue(
    scoreboardReference(scoreboardId),

    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }

      try {
        onData(
          normalizeScoreboard(snapshot.val()),
        );
      } catch (error) {
        onError(toError(error));
      }
    },

    (error) => {
      onError(toError(error));
    },
  );
};

export const retrieveScoreboard = async (
  scoreboardId: string,
): Promise<Scoreboard> => {
  const snapshot = await get(
    scoreboardReference(scoreboardId),
  );

  if (!snapshot.exists()) {
    throw new Error(
      "The selected scoreboard does not exist.",
    );
  }

  return normalizeScoreboard(
    snapshot.val(),
  );
};

// Transaction infrastructure

export const mutateScoreboard = async (
  scoreboardId: string,
  mutation: ScoreboardMutation,
): Promise<Scoreboard> => {
  const reference = scoreboardReference(
    scoreboardId,
  );

  // Populate the SDK's local cache before
  // starting the transaction.
  const initial = await get(reference);

  if (!initial.exists()) {
    throw new Error(
      "The selected scoreboard does not exist.",
    );
  }

  let mutationError: Error | null = null;

  const result = await runTransaction(
    reference,

    (current: unknown) => {
      mutationError = null;

      if (!isRecord(current)) {
        mutationError = new Error(
          "The selected scoreboard does not exist.",
        );

        return undefined;
      }

      try {
        const scoreboard = normalizeScoreboard(
          current,
        );

        const next = mutation(scoreboard);

        return serializeFirebaseData(next);
      } catch (error) {
        mutationError = toError(error);

        return undefined;
      }
    },

    {
      applyLocally: false,
    },
  );

  if (!result.committed) {
    throw (
      mutationError ??
      new Error("Scoreboard transaction cancelled.")
    );
  }

  return normalizeScoreboard(
    result.snapshot.val(),
  );
};

// Configuration

export const createScoreboard = async (
  scoreboard: Scoreboard,
): Promise<string> => {
  const reference = await push(
    ref(database, "/scoreboards"),

    serializeFirebaseData(scoreboard),
  );

  if (!reference.key) {
    throw new Error(
      "Unable to determine the new scoreboard ID.",
    );
  }

  return reference.key;
};

export const updateScoreboardConfiguration = async (
  scoreboardId: string,
  configuration: Partial<ScoreboardConfiguration>,
): Promise<Scoreboard> => {
  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      const next = {
        ...scoreboard,
      };

      if (configuration.scoreboardName !== undefined) {
        const name =
          configuration.scoreboardName.trim();

        if (!name) {
          throw new Error(
            "A scoreboard name is required.",
          );
        }

        next.scoreboardName = name;
      }

      const streamChanged =
        configuration.streamUrl !== undefined &&
        configuration.streamUrl.trim() !==
          scoreboard.streamUrl.trim();

      const teamModeChanged =
        configuration.isTeams !== undefined &&
        configuration.isTeams !== scoreboard.isTeams;

      if (streamChanged || teamModeChanged) {
        assertNoPendingSubmission(scoreboard);
        assertNoBrowserOperation(scoreboard);

        if (
          scoreboard.tournamentOwnership?.owner === "ruby" ||
          scoreboard.tournamentOwnership?.owner === "browser" ||
          (
            !scoreboard.tournamentOwnership &&
            scoreboard.queueManager
          )
        ) {
          throw new Error(
            "Switch to manual mode before changing " +
            "the stream channel or team configuration.",
          );
        }

        if (scoreboard.grandFinalResetContext) {
          throw new Error(
            "Finish the pending Grand Finals reset first.",
          );
        }

        if (
          scoreboard.players.some(
            (player) => player.score !== 0,
          )
        ) {
          throw new Error(
            "Clear the current scores before changing " +
            "the stream channel or team configuration.",
          );
        }
      }

      if (configuration.streamUrl !== undefined) {
        const streamName =
          configuration.streamUrl.trim();

        validateKey(streamName);

        next.streamUrl = streamName;
      }

      if (configuration.isTeams !== undefined) {
        next.isTeams = configuration.isTeams;
      }

      return next;
    },
  );
};

// Transactional player operations

const mutatePlayers = async (
  context: ScoreboardContext,
  mutation: (
    players: [Player, Player],
  ) => [Player, Player],
): Promise<Scoreboard> => {
  return mutateScoreboard(
    context.scoreboardId,

    (scoreboard) => {
      assertScoreboardContext(
        context,
        scoreboard,
      );

      assertPlayableMatch(scoreboard);

      const players = mutation(
        scoreboard.players,
      );

      return {
        ...scoreboard,
        players,
      };
    },
  );
};

export const adjustScore = async (
  context: ScoreboardContext,
  side: PlayerSide,
  amount: 1 | -1,
): Promise<Scoreboard> => {
  validateSide(side);

  if (amount !== 1 && amount !== -1) {
    throw new Error(
      "Score adjustment must be +1 or -1.",
    );
  }

  return mutatePlayers(
    context,

    (players) => {
      const next: [Player, Player] = [
        { ...players[0] },
        { ...players[1] },
      ];

      next[side].score = normalizeScore(
        next[side].score + amount,
      );

      return next;
    },
  );
};

export const clearScores = async (
  context: ScoreboardContext,
): Promise<Scoreboard> => {
  return mutatePlayers(
    context,

    (players) => [
      {
        ...players[0],
        score: 0,
      },
      {
        ...players[1],
        score: 0,
      },
    ],
  );
};

export const swapPlayerSides = async (
  context: ScoreboardContext,
): Promise<Scoreboard> => {
  return mutatePlayers(
    context,

    (players) => [
      {
        ...players[1],
        id: 1,
      },
      {
        ...players[0],
        id: 2,
      },
    ],
  );
};

export const toggleLosers = async (
  context: ScoreboardContext,
  side: PlayerSide,
): Promise<Scoreboard> => {
  validateSide(side);

  return mutatePlayers(
    context,

    (players) => {
      const next: [Player, Player] = [
        { ...players[0] },
        { ...players[1] },
      ];

      next[side].isLosersBracket =
        !next[side].isLosersBracket;

      return next;
    },
  );
};

export const updatePlayerField = async <
  K extends EditablePlayerField,
>(
  context: ScoreboardContext,
  side: PlayerSide,
  field: K,
  value: Player[K],
): Promise<Scoreboard> => {
  validateSide(side);

  return mutatePlayers(
    context,

    (players) => {
      const next: [Player, Player] = [
        { ...players[0] },
        { ...players[1] },
      ];

      next[side] = {
        ...next[side],
        [field]: value,
      };

      return next;
    },
  );
};

// Commentator operations

export const updateCommentatorField = async <
  K extends EditableCommentatorField,
>(
  scoreboardId: string,
  index: number,
  field: K,
  value: Commentator[K],
): Promise<Scoreboard> => {
  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= scoreboard.commentators.length
      ) {
        throw new Error(
          "Invalid commentator position.",
        );
      }

      return {
        ...scoreboard,

        commentators: scoreboard.commentators.map(
          (commentator, position) =>
            position === index
              ? {
                  ...commentator,
                  [field]: value,
                }
              : commentator,
        ),
      };
    },
  );
};

export const swapCommentatorSides = async (
  scoreboardId: string,
): Promise<Scoreboard> => {
  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      if (scoreboard.commentators.length < 2) {
        throw new Error(
          "Two commentators are required.",
        );
      }

      const commentators = [
        ...scoreboard.commentators,
      ];

      const left = commentators[0];
      const right = commentators[1];

      commentators[0] = {
        ...right,
        id: 1,
      };

      commentators[1] = {
        ...left,
        id: 2,
      };

      return {
        ...scoreboard,
        commentators,
      };
    },
  );
};

// Game and round edits

export const updateGameField = async (
  context: ScoreboardContext,
  field: EditableGameField,
  value: string,
  operationId?: string,
): Promise<Scoreboard> => {
  return mutateScoreboard(
    context.scoreboardId,

    (scoreboard) => {
      assertScoreboardContext(context, scoreboard);
      assertNoPendingSubmission(scoreboard);

      const owner =
        effectiveTournamentOwner(scoreboard);

      if (!owner || owner === "ruby") {
        throw new Error(
          "The current game and round are managed externally.",
        );
      }

      if (operationId) {
        assertBrowserOperation(
          scoreboard,
          operationId,
        );
      } else {
        assertNoBrowserOperation(scoreboard);
      }

      return {
        ...scoreboard,

        gameInfo: {
          ...scoreboard.gameInfo,
          [field]: value,
        },
      };
    },
  );
};

// Independent configuration fields

export const updateScoreboardName = async (
  scoreboardId: string,
  name: string,
): Promise<void> => {
  const trimmed = name.trim();

  if (!trimmed) {
    throw new Error(
      "A scoreboard name is required.",
    );
  }

  await update(
    scoreboardReference(scoreboardId),
    {
      scoreboardName: trimmed,
    },
  );
};