type WriteOperation =
  () => Promise<unknown>;

type ErrorHandler =
  (error: Error) => void;

interface PendingWrite {
  operation: WriteOperation;
  timer: ReturnType<typeof setTimeout>;
}

export class ScoreboardDebounce {
  private readonly pending =
    new Map<string, PendingWrite>();

  private readonly delay: number;

  private readonly onError: ErrorHandler;

  private writeChain: Promise<void> =
    Promise.resolve();

  private disposed = false;

  constructor(
    onError: ErrorHandler,
    delay = 3000,
  ) {
    this.onError = onError;
    this.delay = delay;
  }

  public schedule(
    key: string,
    operation: WriteOperation,
  ): void {
    if (this.disposed) {
      return;
    }

    this.cancel(key);

    const timer = setTimeout(() => {
      const write = this.pending.get(key);

      if (!write) {
        return;
      }

      this.pending.delete(key);

      void this.enqueue(
        write.operation,
      );
    }, this.delay);

    this.pending.set(key, {
      operation,
      timer,
    });
  }

  public hasPending(
    key?: string,
  ): boolean {
    if (key !== undefined) {
      return this.pending.has(key);
    }

    return this.pending.size > 0;
  }

  public pendingKeys(): string[] {
    return Array.from(
      this.pending.keys(),
    );
  }

  public cancel(
    key: string,
  ): void {
    const write = this.pending.get(key);

    if (!write) {
      return;
    }

    clearTimeout(write.timer);

    this.pending.delete(key);
  }

  public cancelAll(): void {
    for (const key of this.pending.keys()) {
      this.cancel(key);
    }
  }

  public async flush(
    key: string,
  ): Promise<void> {
    const write = this.pending.get(key);

    if (!write) {
      return;
    }

    this.cancel(key);

    await this.enqueue(
      write.operation,
    );
  }

  public async flushAll(): Promise<void> {
    const writes = Array.from(
      this.pending.values(),
    );

    this.cancelAll();

    for (const write of writes) {
      this.enqueue(
        write.operation,
      );
    }

    await this.writeChain;
  }

  public async waitForWrites(): Promise<void> {
    await this.writeChain;
  }

  public dispose(): void {
    this.disposed = true;

    this.cancelAll();
  }

  private enqueue(
    operation: WriteOperation,
  ): Promise<void> {
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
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
}