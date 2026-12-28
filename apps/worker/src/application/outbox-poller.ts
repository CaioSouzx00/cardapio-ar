import type { OutboxRelaySummary } from "./outbox-relay.js";
import type { Logger } from "../shared/logging/logger.js";

export type PollerTimerHandle = {
  unref?: () => void;
};

export type OutboxPollerOptions = {
  basePollMs: number;
  idlePollMs: number;
  logger: Logger;
  setTimer?: (fn: () => void, delayMs: number) => PollerTimerHandle;
  clearTimer?: (handle: PollerTimerHandle) => void;
};

export class OutboxPoller {
  private readonly setTimer: (fn: () => void, delayMs: number) => PollerTimerHandle;
  private readonly clearTimer: (handle: PollerTimerHandle) => void;
  private stopping = false;
  private timer: PollerTimerHandle | undefined;
  private idlePolls = 0;

  constructor(
    private readonly relay: { relayOnce: () => Promise<OutboxRelaySummary> },
    private readonly options: OutboxPollerOptions,
  ) {
    this.setTimer = options.setTimer ?? ((fn, delayMs) => setTimeout(fn, delayMs));
    this.clearTimer =
      options.clearTimer ?? ((handle) => clearTimeout(handle as unknown as NodeJS.Timeout));
  }

  start(): void {
    void this.runTickLoop();
  }

  stop(): void {
    if (this.stopping) return;
    this.stopping = true;
    if (this.timer !== undefined) {
      this.clearTimer(this.timer);
      this.timer = undefined;
    }
  }

  async tickOnce(): Promise<number> {
    let nextDelayMs = this.options.basePollMs;
    try {
      const summary = await this.relay.relayOnce();
      if (summary.claimed > 0) {
        this.idlePolls = 0;
        nextDelayMs = Math.min(1_000, this.options.basePollMs);
      } else {
        this.idlePolls = Math.min(this.idlePolls + 1, 3);
        nextDelayMs = Math.min(
          this.options.idlePollMs,
          this.options.basePollMs + this.idlePolls * 1_000,
        );
      }
    } catch (error) {
      this.options.logger.error("worker.outbox_tick_failed", {
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
      nextDelayMs = this.options.idlePollMs;
    }
    return nextDelayMs;
  }

  private async runTickLoop(): Promise<void> {
    if (this.stopping) return;
    const nextDelayMs = await this.tickOnce();
    if (this.stopping) return;
    this.timer = this.setTimer(() => {
      void this.runTickLoop();
    }, nextDelayMs);
    this.timer.unref?.();
  }
}
