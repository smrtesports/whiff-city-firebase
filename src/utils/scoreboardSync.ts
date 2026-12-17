import type { Unsubscribe } from "firebase/database";
import type { PlayerLocation } from "./playerLocation";

import {
  subscribeScoreboard,
  adjustScore,
  clearScores,
  swapPlayerSides,
  updatePlayerField,
  updateCommentatorField,
  updateGameField,
  swapCommentatorSides,
  type PlayerSide,
  type EditablePlayerField,
  type EditableCommentatorField,
  type EditableGameField,
} from "./scoreboardService";

import {
  setPlayerScore,
  setPlayerLocation,
  setPlayerLosersStatus,
  updateTeammateName,
  rotateTeamPlayer,
} from "./scoreboardActions";

import {
  captureScoreboardContext,
  sameScoreboardContext,
  normalizeScoreboard,
} from "./scoreboardState";

import type {
  Scoreboard,
  ScoreboardContext,
  Player,
  Commentator,
} from "./types";

type WriteOperation = () => Promise<Scoreboard>;

type LocalEdit = (scoreboard: Scoreboard) => Scoreboard;

type ErrorHandler = (error: Error) => void;

type DataHandler = (scoreboard: Scoreboard | null) => void;

interface PendingEdit {
  key: string;
  context: ScoreboardContext | null;
  apply: LocalEdit;
  write: WriteOperation;
  timer: ReturnType<typeof setTimeout> | null;
  promise: Promise<void> | null;
}

export class ScoreboardSync {
  private scoreboardId = "";
  private remote: Scoreboard | null = null;
  private unsubscribe: Unsubscribe | null = null;

  private pending = new Map<string, PendingEdit>();

  private generation = 0;
  private snapshotRevision = 0;
  private disposed = false;

  private initialReject:
    ((error: Error) => void) | null = null;

  private writeChain: Promise<void> = Promise.resolve();

  private writeFailure: Error | null = null;

  constructor(
    private readonly onData: DataHandler,
    private readonly onError: ErrorHandler,
    private readonly debounceDelay = 3000,
  ) {}

  public async select(
    scoreboardId: string,
  ): Promise<void> {
    if (this.disposed) {
      return;
    }

    await this.flush();

    if (this.disposed) {
      return;
    }

    this.detach();

    this.scoreboardId = scoreboardId;
    this.remote = null;

    this.onData(null);

    if (!scoreboardId) {
      return;
    }

    const generation = this.generation;

    await new Promise<void>((resolve, reject) => {
      let initialized = false;

      this.initialReject = reject;

      try {
        this.unsubscribe = subscribeScoreboard(
          scoreboardId,

          (scoreboard) => {
            if (
              this.disposed ||
              generation !== this.generation
            ) {
              return;
            }

            if (!scoreboard) {
              this.remote = null;
              this.cancelPending();
              this.onData(null);

              const error = new Error(
                "The selected scoreboard does not exist.",
              );

              if (!initialized) {
                initialized = true;
                this.initialReject = null;
                reject(error);
              } else {
                this.onError(error);
              }

              return;
            }

            this.snapshotRevision += 1;

            this.receive(scoreboard);

            if (!initialized) {
              initialized = true;
              this.initialReject = null;
              resolve();
            }
          },

          (error) => {
            if (
              this.disposed ||
              generation !== this.generation
            ) {
              return;
            }

            this.remote = null;
            this.cancelPending();
            this.onData(null);

            if (!initialized) {
              initialized = true;
              this.initialReject = null;
              reject(error);
            } else {
              this.onError(error);
            }
          },
        );
      } catch (error) {
        this.initialReject = null;
        reject(error);
      }
    });
  }

  public getRemote(): Scoreboard | null {
    return this.remote
      ? this.clone(this.remote)
      : null;
  }

  public getDisplayed(): Scoreboard | null {
    if (!this.remote) {
      return null;
    }

    let scoreboard = this.clone(this.remote);

    for (const edit of this.pending.values()) {
      scoreboard = edit.apply(scoreboard);
    }

    return scoreboard;
  }

  public getContext(): ScoreboardContext {
    if (!this.remote || !this.scoreboardId) {
      throw new Error(
        "No scoreboard is currently loaded.",
      );
    }

    return captureScoreboardContext(
      this.scoreboardId,
      this.remote,
    );
  }

  public hasPending(): boolean {
    return this.pending.size > 0;
  }

  // Incoming state: never initiates persistence.

  private receive(scoreboard: Scoreboard): void {
    this.remote = this.clone(scoreboard);

    this.removeStaleEdits();
    this.publish();
  }

  private publish(): void {
    if (!this.disposed) {
      this.onData(this.getDisplayed());
    }
  }

  private removeStaleEdits(): void {
    if (!this.remote) {
      return;
    }

    const current = this.getContext();

    let removed = false;

    for (const [key, edit] of this.pending) {
      if (
        edit.context &&
        !sameScoreboardContext(
          edit.context,
          current,
        )
      ) {
        this.cancel(key);
        removed = true;
      }
    }

    if (removed) {
      this.recordFailure(
        new Error(
          "Pending player or game edits were discarded " +
          "because the active match changed.",
        ),
      );
    }
  }

  // Debounced player metadata.

  public editPlayer<K extends EditablePlayerField>(
    side: PlayerSide,
    field: K,
    value: Player[K],
  ): void {
    const context = this.getContext();

    this.schedule({
      key: `players/${side}/${field}`,
      context,

      apply: (scoreboard) =>
        this.patchPlayer(
          scoreboard,
          side,
          (player) => ({
            ...player,
            [field]: value,
          }),
        ),

      write: () =>
        updatePlayerField(
          context,
          side,
          field,
          value,
        ),
    });
  }

  public editPlayerLocation(
    side: PlayerSide,
    location: PlayerLocation,
  ): void {
    const context = this.getContext();

    this.schedule({
      key: `players/${side}/location`,
      context,

      apply: (scoreboard) =>
        this.patchPlayer(
          scoreboard,
          side,
          (player) => ({
            ...player,
            ...location,
          }),
        ),

      write: () =>
        setPlayerLocation(
          context,
          side,
          location,
        ),
    });
  }

  public editTeammate(
    side: PlayerSide,
    index: number,
    name: string,
  ): void {
    const context = this.getContext();

    this.schedule({
      key: `players/${side}/teammates/${index}/name`,
      context,

      apply: (scoreboard) =>
        this.patchPlayer(
          scoreboard,
          side,
          (player) => ({
            ...player,

            teammates: (player.teammates ?? []).map(
              (teammate, position) =>
                position === index
                  ? {
                      ...teammate,
                      name,
                    }
                  : teammate,
            ),
          }),
        ),

      write: () =>
        updateTeammateName(
          context,
          side,
          index,
          name,
        ),
    });
  }

  public editCommentator<
    K extends EditableCommentatorField,
  >(
    index: number,
    field: K,
    value: Commentator[K],
  ): void {
    const scoreboardId = this.scoreboardId;

    if (!scoreboardId || !this.remote) {
      throw new Error(
        "No scoreboard is currently loaded.",
      );
    }

    this.schedule({
      key: `commentators/${index}/${field}`,
      context: null,

      apply: (scoreboard) => ({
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
      }),

      write: () =>
        updateCommentatorField(
          scoreboardId,
          index,
          field,
          value,
        ),
    });
  }

  public editGame(
    field: EditableGameField,
    value: string,
  ): void {
    const context = this.getContext();

    this.schedule({
      key: `gameInfo/${field}`,
      context,

      apply: (scoreboard) => ({
        ...scoreboard,

        gameInfo: {
          ...scoreboard.gameInfo,
          [field]: value,
        },
      }),

      write: () =>
        updateGameField(
          context,
          field,
          value,
        ),
    });
  }

  // Immediate transactional operations.

  public increment(
    side: PlayerSide,
  ): Promise<void> {
    const context = this.getContext();

    return this.run(() =>
      adjustScore(context, side, 1),
    );
  }

  public decrement(
    side: PlayerSide,
  ): Promise<void> {
    const context = this.getContext();

    return this.run(() =>
      adjustScore(context, side, -1),
    );
  }

  public setScore(
    side: PlayerSide,
    score: number,
  ): Promise<void> {
    const context = this.getContext();

    return this.run(() =>
      setPlayerScore(
        context,
        side,
        score,
      ),
    );
  }

  public clearScores(): Promise<void> {
    const context = this.getContext();

    return this.run(() =>
      clearScores(context),
    );
  }

  public setLosers(
    side: PlayerSide,
    value: boolean,
  ): Promise<void> {
    const context = this.getContext();

    return this.run(() =>
      setPlayerLosersStatus(
        context,
        side,
        value,
      ),
    );
  }

  public async rotateTeammates(
    side: PlayerSide,
    eliminate = false,
  ): Promise<void> {
    const context = this.getContext();

    await this.flush();

    await this.run(() =>
      rotateTeamPlayer(
        context,
        side,
        eliminate,
      ),
    );
  }

  public async swapSides(): Promise<void> {
    const context = this.getContext();

    await this.flush();

    await this.run(() =>
      swapPlayerSides(context),
    );
  }

  public async swapCommentators(): Promise<void> {
    const scoreboardId = this.scoreboardId;

    await this.flush();

    await this.run(() =>
      swapCommentatorSides(scoreboardId),
    );
  }

  // Used for explicit tournament transitions.

  public run(
    operation: WriteOperation,
  ): Promise<void> {
    return this.enqueue(async () => {
      await this.executeWrite(operation);
    });
  }

  private async executeWrite(
    operation: WriteOperation,
  ): Promise<void> {
    const generation = this.generation;
    const revision = this.snapshotRevision;

    const confirmed = await operation();

    if (
      this.disposed ||
      generation !== this.generation
    ) {
      return;
    }

    // Do not overwrite a snapshot received while
    // this transaction was in progress.
    if (revision === this.snapshotRevision) {
      this.receive(confirmed);
    }
  }

  // Independent field debouncing.

  private schedule(
    input: Omit<PendingEdit, "timer" | "promise">,
  ): void {
    if (this.disposed) {
      return;
    }

    this.cancel(input.key);

    const edit: PendingEdit = {
      ...input,
      timer: null,
      promise: null,
    };

    edit.timer = setTimeout(() => {
      void this.commit(edit).catch(
        () => undefined,
      );
    }, this.debounceDelay);

    this.pending.set(edit.key, edit);

    this.publish();
  }

  private commit(
    edit: PendingEdit,
  ): Promise<void> {
    if (edit.promise) {
      return edit.promise;
    }

    if (this.pending.get(edit.key) !== edit) {
      return Promise.resolve();
    }

    if (edit.timer !== null) {
      clearTimeout(edit.timer);
      edit.timer = null;
    }

    edit.promise = this.enqueue(async () => {
      if (this.pending.get(edit.key) !== edit) {
        return;
      }

      try {
        await this.executeWrite(edit.write);
      } finally {
        if (this.pending.get(edit.key) === edit) {
          this.pending.delete(edit.key);
        }

        this.publish();
      }
    });

    return edit.promise;
  }

  public async flush(): Promise<void> {
    const edits = Array.from(
      this.pending.values(),
    );

    await Promise.allSettled(
      edits.map((edit) =>
        this.commit(edit),
      ),
    );

    await this.writeChain;

    const failure = this.writeFailure;

    this.writeFailure = null;

    if (failure) {
      throw failure;
    }
  }

  private enqueue(
    operation: () => Promise<void>,
  ): Promise<void> {
    const generation = this.generation;

    const result = this.writeChain.then(
      async () => {
        if (
          this.disposed ||
          generation !== this.generation
        ) {
          return;
        }

        await operation();
      },
    );

    this.writeChain = result.catch(
      (error: unknown) => {
        this.recordFailure(error);
      },
    );

    return result;
  }

  private recordFailure(
    error: unknown,
  ): void {
    const normalized =
      error instanceof Error
        ? error
        : new Error(String(error));

    this.writeFailure = normalized;

    if (!this.disposed) {
      this.onError(normalized);
    }
  }

  private cancel(key: string): void {
    const edit = this.pending.get(key);

    if (!edit) {
      return;
    }

    if (edit.timer !== null) {
      clearTimeout(edit.timer);
    }

    this.pending.delete(key);
  }

  public cancelPending(): void {
    for (const key of this.pending.keys()) {
      this.cancel(key);
    }
  }

  private detach(): void {
    this.generation += 1;

    this.unsubscribe?.();
    this.unsubscribe = null;

    this.initialReject?.(
      new Error(
        "Scoreboard subscription cancelled.",
      ),
    );

    this.initialReject = null;

    this.cancelPending();
  }

  public dispose(): void {
    this.disposed = true;

    this.detach();

    this.remote = null;
  }

  private patchPlayer(
    scoreboard: Scoreboard,
    side: PlayerSide,
    mutation: (player: Player) => Player,
  ): Scoreboard {
    const players: [Player, Player] = [
      { ...scoreboard.players[0] },
      { ...scoreboard.players[1] },
    ];

    players[side] = mutation(players[side]);

    return {
      ...scoreboard,
      players,
    };
  }

  private clone(
    scoreboard: Scoreboard,
  ): Scoreboard {
    return normalizeScoreboard(
      JSON.parse(JSON.stringify(scoreboard)),
    );
  }
}
