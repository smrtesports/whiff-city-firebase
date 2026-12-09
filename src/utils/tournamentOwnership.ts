import { mutateScoreboard } from "./scoreboardService";

import {
  effectiveTournamentOwner,
  assertBrowserOperation,
} from "./scoreboardState";

import type {
  Scoreboard,
  TournamentOwner,
  BrowserSubmissionIntent,
} from "./types";

const validOwners: TournamentOwner[] = [
  "ruby",
  "browser",
  "manual",
];

export const transferTournamentOwnership = async (
  scoreboardId: string,
  target: TournamentOwner,
): Promise<Scoreboard> => {
  if (!validOwners.includes(target)) {
    throw new Error("Invalid tournament owner.");
  }

  const generation = crypto.randomUUID();
  const updatedAt = new Date().toISOString();

  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      const previous =
        effectiveTournamentOwner(scoreboard);

      if (
        scoreboard.tournamentOwnership?.owner ===
          target &&
        previous === target
      ) {
        return scoreboard;
      }

      if (scoreboard.tournamentOperation) {
        throw new Error(
          "A tournament operation is still active. " +
          "Ownership cannot be transferred.",
        );
      }

      if (scoreboard.pendingSubmission) {
        throw new Error(
          "Reconcile the pending result before " +
          "transferring ownership.",
        );
      }

      if (scoreboard.grandFinalResetContext) {
        throw new Error(
          "Finish the Grand Finals reset before " +
          "transferring ownership.",
        );
      }

      const changingOwner = previous !== target;

      if (
        changingOwner &&
        scoreboard.players.some(
          (player) => player.score !== 0,
        )
      ) {
        throw new Error(
          "Ownership can only be transferred " +
          "between matches with cleared scores.",
        );
      }

      const next: Scoreboard = {
        ...scoreboard,

        tournamentOwnership: {
          owner: target,
          generation,
          updatedAt,
        },
      };

      if (
        changingOwner &&
        next.queueManager
      ) {
        // Preserve the old manager state for review,
        // but don't treat it as the active controller.
        next.suspendedQueueManager =
          next.queueManager;

        delete next.queueManager;
      }

      return next;
    },
  );
};

export const acquireBrowserOperation = async (
  scoreboardId: string,
  operationId: string,
): Promise<Scoreboard> => {
  const startedAt = new Date().toISOString();

  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      if (
        effectiveTournamentOwner(scoreboard) !==
        "browser"
      ) {
        throw new Error(
          "The browser does not own this tournament.",
        );
      }

      if (scoreboard.pendingSubmission) {
        throw new Error(
          "A previous result requires reconciliation.",
        );
      }

      if (scoreboard.tournamentOperation) {
        throw new Error(
          "Another tournament operation is active.",
        );
      }

      // Establish explicit browser ownership when
      // first using an older, unmanaged scoreboard.
      const ownership =
        scoreboard.tournamentOwnership ?? {
          owner: "browser" as const,
          generation: operationId,
          updatedAt: startedAt,
        };

      return {
        ...scoreboard,

        tournamentOwnership: ownership,

        tournamentOperation: {
          id: operationId,
          owner: "browser",
          generation: ownership.generation,
          startedAt,
        },
      };
    },
  );
};

export const releaseBrowserOperation = async (
  scoreboardId: string,
  operationId: string,
): Promise<Scoreboard> => {
  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      assertBrowserOperation(
        scoreboard,
        operationId,
      );

      const next = {
        ...scoreboard,
      };

      delete next.tournamentOperation;

      return next;
    },
  );
};

export const markBrowserSubmission = async (
  scoreboardId: string,
  operationId: string,
  submission: BrowserSubmissionIntent,
): Promise<Scoreboard> => {
  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      assertBrowserOperation(
        scoreboard,
        operationId,
      );

      if (
        scoreboard.tournamentOperation?.submission
      ) {
        throw new Error(
          "This operation already contains a " +
          "submission intent.",
        );
      }

      const winner = scoreboard.players.find(
        (player) =>
          player.startId === submission.winnerId,
      );

      const loser = scoreboard.players.find(
        (player) =>
          player.startId === submission.loserId,
      );

      if (
        !winner ||
        !loser ||
        winner.score !== submission.winnerScore ||
        loser.score !== submission.loserScore
      ) {
        throw new Error(
          "The scoreboard changed before " +
          "submission could begin.",
        );
      }

      return {
        ...scoreboard,

        tournamentOperation: {
          ...scoreboard.tournamentOperation!,
          submission,
        },
      };
    },
  );
};

export const confirmBrowserSubmission = async (
  scoreboardId: string,
  operationId: string,
): Promise<Scoreboard> => {
  const confirmedAt =
    new Date().toISOString();

  return mutateScoreboard(
    scoreboardId,

    (scoreboard) => {
      assertBrowserOperation(
        scoreboard,
        operationId,
      );

      const operation =
        scoreboard.tournamentOperation!;

      const submission =
        operation.submission;

      if (!submission) {
        throw new Error(
          "No submission intent is recorded.",
        );
      }

      const next: Scoreboard = {
        ...scoreboard,

        lastSubmission: {
          id: operationId,
          setId: submission.setId,
          winnerId: submission.winnerId,
          winnerScore: submission.winnerScore,
          loserScore: submission.loserScore,
          confirmedAt,
        },

        tournamentOperation: {
          ...operation,

          submission: {
            ...submission,
            confirmedAt,
          },
        },
      };

      if (submission.resetContext) {
        next.grandFinalResetContext =
          submission.resetContext;
      } else if (submission.grandFinalReset) {
        delete next.grandFinalResetContext;
      }

      return next;
    },
  );
};
