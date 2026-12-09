import {
  get,
  getDatabase,
  ref,
  runTransaction,
} from "firebase/database";

import { firebase } from "./firebase";

import {
  assertNoPendingSubmission,
  assertScoreboardContext,
  normalizeScore,
  normalizeScoreboard,
  serializeFirebaseData,
} from "./scoreboardState";

import type {
  Scoreboard,
  ScoreboardContext,
  Player,
  GameInfo,
} from "./types";

import type {
  PlayerSide,
} from "./scoreboardService";

type Mutation = (
  scoreboard: Scoreboard,
) => Scoreboard;

const database = getDatabase(firebase);

const assertPlayerSide = (
  side: PlayerSide,
): void => {
  if (side !== 0 && side !== 1) {
    throw new Error("Invalid player side.");
  }
};

const assertBrowserQueueAccess = (
  scoreboard: Scoreboard,
): void => {
  assertNoPendingSubmission(scoreboard);

  const owner =
    scoreboard.tournamentOwnership?.owner;

  if (
    owner === "ruby" ||
    owner === "manual" ||
    (!owner && scoreboard.queueManager)
  ) {
    throw new Error(
      "The browser does not own tournament management.",
    );
  }
};

const assertPlayerAccess = (
  scoreboard: Scoreboard,
): void => {
  assertNoPendingSubmission(scoreboard);

  const owner =
    scoreboard.tournamentOwnership?.owner;

  if (
    owner === "ruby" ||
    owner === "browser" ||
    (!owner && scoreboard.queueManager)
  ) {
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

const transact = async (
  context: ScoreboardContext,
  mutation: Mutation,
): Promise<Scoreboard> => {
  if (
    !context.scoreboardId ||
    /[.#$\[\]/\x00-\x1F\x7F]/.test(
      context.scoreboardId,
    )
  ) {
    throw new Error(
      "Invalid scoreboard identifier.",
    );
  }

  const reference = ref(
    database,
    `/scoreboards/${context.scoreboardId}`,
  );

  const initial = await get(reference);

  if (!initial.exists()) {
    throw new Error(
      "The selected scoreboard does not exist.",
    );
  }

  let failure: Error | null = null;

  const result = await runTransaction(
    reference,

    (current: unknown) => {
      failure = null;

      try {
        const scoreboard =
          normalizeScoreboard(current);

        assertScoreboardContext(
          context,
          scoreboard,
        );

        return serializeFirebaseData(
          mutation(scoreboard),
        );
      } catch (error) {
        failure =
          error instanceof Error
            ? error
            : new Error(String(error));

        return undefined;
      }
    },

    {
      applyLocally: false,
    },
  );

  if (!result.committed) {
    throw (
      failure ??
      new Error(
        "Scoreboard transaction cancelled.",
      )
    );
  }

  return normalizeScoreboard(
    result.snapshot.val(),
  );
};

const mutatePlayer = async (
  context: ScoreboardContext,
  side: PlayerSide,
  mutation: (player: Player) => Player,
): Promise<Scoreboard> => {
  assertPlayerSide(side);

  return transact(
    context,

    (scoreboard) => {
      assertPlayerAccess(scoreboard);

      const players: [Player, Player] = [
        { ...scoreboard.players[0] },
        { ...scoreboard.players[1] },
      ];

      players[side] = mutation(
        players[side],
      );

      return {
        ...scoreboard,
        players,
      };
    },
  );
};

export const setPlayerScore = async (
  context: ScoreboardContext,
  side: PlayerSide,
  score: number,
): Promise<Scoreboard> => {
  return mutatePlayer(
    context,
    side,

    (player) => ({
      ...player,
      score: normalizeScore(score),
    }),
  );
};

export const setPlayerLosersStatus = async (
  context: ScoreboardContext,
  side: PlayerSide,
  value: boolean,
): Promise<Scoreboard> => {
  return mutatePlayer(
    context,
    side,

    (player) => ({
      ...player,
      isLosersBracket: value,
    }),
  );
};

export const updateTeammateName = async (
  context: ScoreboardContext,
  side: PlayerSide,
  index: number,
  name: string,
): Promise<Scoreboard> => {
  return mutatePlayer(
    context,
    side,

    (player) => {
      const teammates = [
        ...(player.teammates ?? []),
      ];

      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= teammates.length
      ) {
        throw new Error(
          "Invalid teammate position.",
        );
      }

      teammates[index] = {
        ...teammates[index],
        name,
      };

      return {
        ...player,
        teammates,
      };
    },
  );
};

export const rotateTeamPlayer = async (
  context: ScoreboardContext,
  side: PlayerSide,
  eliminate = false,
): Promise<Scoreboard> => {
  return mutatePlayer(
    context,
    side,

    (player) => {
      const teammates = [
        ...(player.teammates ?? []),
      ];

      const nextPlayer = teammates.shift();

      if (!nextPlayer) {
        throw new Error(
          "No teammate is available to rotate in.",
        );
      }

      teammates.push({
        name: player.playerName,
        isEliminated: eliminate,
      });

      return {
        ...player,
        playerName: nextPlayer.name,
        teammates,
      };
    },
  );
};

export const updateTournamentUrl = async (
  context: ScoreboardContext,
  url: string,
): Promise<Scoreboard> => {
  return transact(
    context,

    (scoreboard) => {
      assertBrowserQueueAccess(scoreboard);

      if (
        scoreboard.grandFinalResetContext &&
        url.trim() !== scoreboard.startGGUri?.trim()
      ) {
        throw new Error(
          "Finish the Grand Finals reset before " +
          "changing tournaments.",
        );
      }

      return {
        ...scoreboard,
        startGGUri: url.trim(),
      };
    },
  );
};

export const loadBrowserMatch = async (
  context: ScoreboardContext,
  players: [Player, Player],
  gameInfo: GameInfo,
): Promise<Scoreboard> => {
  return transact(
    context,

    (scoreboard) => {
      assertBrowserQueueAccess(scoreboard);

      return {
        ...scoreboard,

        players: [
          {
            ...players[0],
            id: 1,
            score: normalizeScore(
              players[0].score,
            ),
          },
          {
            ...players[1],
            id: 2,
            score: normalizeScore(
              players[1].score,
            ),
          },
        ],

        gameInfo: {
          ...scoreboard.gameInfo,
          ...gameInfo,
        },
      };
    },
  );
};