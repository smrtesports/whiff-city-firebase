import {
  subscribeScoreboard,
  adjustScore,
  clearScores,
  swapPlayerSides,
  toggleLosers,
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

import type { Unsubscribe } from "firebase/database";

type WriteOperation = () => Promise<Scoreboard>;

type LocalEdit = (
  scoreboard: Scoreboard,
) => Scoreboard;

type ErrorHandler = (
  error: Error,
) => void;

type DataHandler = (
  scoreboard: Scoreboard | null,
) => void;

interface PendingEdit {
  key: string;
  revision: number;
  context: ScoreboardContext | null;
  apply: LocalEdit;
  write: WriteOperation;
  timer: ReturnType<typeof setTimeout> | null;
}

export class ScoreboardSync {
  private scoreboardId = "";

  private remote: Scoreboard | null = null;

  private unsubscribe: Unsubscribe | null = null;

  private pending = new Map<
    string,
    PendingEdit
  >();

  private revision = 0;

  private generation = 0;

  private disposed = false;

  private writeChain: Promise<void> =
    Promise.resolve();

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

    this.detach();

    this.scoreboardId = scoreboardId;

    this.remote = null;

    this.onData(null);

    if (!scoreboardId) {
      return;
    }

    const generation = this.generation;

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

          return;
        }

        this.receive(scoreboard);
      },

      (error) => {
        if (
          this.disposed ||
          generation !== this.generation
        ) {
          return;
        }

        this.onError(error);
      },
    );
  }

  public getRemote(): Scoreboard | null {
    if (!this.remote) {
      return null;
    }

    return this.clone(this.remote);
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

  // Receiving Firebase data never queues writes.

  private receive(
    scoreboard: Scoreboard,
  ): void {
    this.remote = this.clone(scoreboard);

    this.removeStaleEdits();

    this.publish();
  }

  private publish(): void {
    if (this.disposed) {
      return;
    }

    this.onData(
      this.getDisplayed(),
    );
  }

  private removeStaleEdits(): void {
    if (!this.remote) {
      return;
    }

    const current = this.getContext();

    let removed = false;

    for (const [key, edit] of this.pending) {
      if (!edit.context) {
        continue;
      }

      if (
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
      this.onError(
        new Error(
          "Pending player or game edits were discarded " +
          "because the active match changed.",
        ),
      );
    }
  }

  // Deliberate operator edits

  public editPlayer<
    K extends EditablePlayerField,
  >(
    side: PlayerSide,
    field: K,
    value: Player[K],
  ): void {
    const context = this.getContext();

    this.schedule({
      key: `players/${side}/${field}`,

      context,

      apply: (scoreboard) => {
        const players: [Player, Player] = [
          { ...scoreboard.players[0] },
          { ...scoreboard.players[1] },
        ];

        players[side] = {
          ...players[side],
          [field]: value,
        };

        return {
          ...scoreboard,
          players,
        };
      },

      write: () =>
        updatePlayerField(
          context,
          side,
          field,
          value,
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
    const scoreboardId =
      this.scoreboardId;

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

  // Immediate transactional operations

  public increment(
    side: PlayerSide,
  ): Promise<void> {
    const context = this.getContext();

    return this.enqueue(async () => {
      await adjustScore(
        context,
        side,
        1,
      );
    });
  }

  public decrement(
    side: PlayerSide,
  ): Promise<void> {
    const context = this.getContext();

    return this.enqueue(async () => {
      await adjustScore(
        context,
        side,
        -1,
      );
    });
  }

  public clearScores(): Promise<void> {
    const context = this.getContext();

    return this.enqueue(async () => {
      await clearScores(context);
    });
  }

  public toggleLosers(
    side: PlayerSide,
  ): Promise<void> {
    const context = this.getContext();

    return this.enqueue(async () => {
      await toggleLosers(
        context,
        side,
      );
    });
  }

  public async swapSides(): Promise<void> {
    const context = this.getContext();

    await this.flush();

    await this.enqueue(async () => {
      await swapPlayerSides(
        context,
      );
    });
  }

  public async swapCommentators(): Promise<void> {
    const scoreboardId =
      this.scoreboardId;

    await this.flush();

    await this.enqueue(async () => {
      await swapCommentatorSides(
        scoreboardId,
      );
    });
  }

  // Field-specific debouncing

  private schedule(
    input: Omit<
      PendingEdit,
      "revision" | "timer"
    >,
  ): void {
    if (this.disposed) {
      return;
    }

    this.cancel(input.key);

    const revision = ++this.revision;

    const edit: PendingEdit = {
      ...input,
      revision,
      timer: null,
    };

    edit.timer = setTimeout(() => {
      void this.commit(
        input.key,
        revision,
      );
    }, this.debounceDelay);

    this.pending.set(
      input.key,
      edit,
    );

    this.publish();
  }

  private async commit(
    key: string,
    revision: number,
  ): Promise<void> {
    const edit = this.pending.get(key);

    if (
      !edit ||
      edit.revision !== revision
    ) {
      return;
    }

    if (edit.timer !== null) {
      clearTimeout(edit.timer);
      edit.timer = null;
    }

    await this.enqueue(async () => {
      const current = this.pending.get(key);

      if (
        !current ||
        current.revision !== revision
      ) {
        return;
      }

      try {
        await edit.write();
      } finally {
        const latest = this.pending.get(key);

        if (
          latest?.revision === revision
        ) {
          this.pending.delete(key);
        }

        this.publish();
      }
    });
  }

  public async flush(): Promise<void> {
    const edits = Array.from(
      this.pending.values(),
    );

    for (const edit of edits) {
      await this.commit(
        edit.key,
        edit.revision,
      );
    }

    await this.writeChain;
  }

  private enqueue(
    operation: () => Promise<void>,
  ): Promise<void> {
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        if (this.disposed) {
          return;
        }

        try {
          await operation();
        } catch (error) {
          this.onError(
            error instanceof Error
              ? error
              : new Error(String(error)),
          );
        }
      });

    return this.writeChain;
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

    this.cancelPending();
  }

  public dispose(): void {
    this.disposed = true;

    this.detach();

    this.remote = null;
  }

  private clone(
    scoreboard: Scoreboard,
  ): Scoreboard {
    return normalizeScoreboard(
      JSON.parse(
        JSON.stringify(scoreboard),
      ),
    );
  }
}