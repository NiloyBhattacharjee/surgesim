import { Priority, type EventHandle } from "../kernel/index.js";
import { LinkedComponent, type ComponentInit, type MovingEntity, type SimContext } from "../model/index.js";
import type { SampleProvider } from "../rng/index.js";
import type { ComponentSchema } from "../schema/index.js";

/** One attempt, kept on the entity that carries it. Policies stack, so attempts nest: `outer` is the one this is part of. */
interface Attempt {
  readonly client: RetryPolicy;
  readonly outer: Attempt | undefined;
  timer?: EventHandle;
  timedOut: boolean;
}
const ATTEMPT = "attempt";
const attemptOf = (entity: MovingEntity) => entity.attributes[ATTEMPT] as Attempt | undefined;

/**
 * `entity` is back with its client: the one that made attempt `last` if it failed, or every client if it reached an
 * EntitySink (no `last`). Ends those attempts, innermost first, by stopping their timers. Returns false if one of them
 * had already timed out: that client has moved on, so nobody is waiting for this.
 */
export function settle(entity: MovingEntity, last?: Attempt): boolean {
  for (let a = attemptOf(entity); a !== undefined; a = a.outer) {
    if (a.timedOut) return false;
    a.timer?.cancel();
    if (a === last) break;
  }
  return true;
}

/**
 * Retries failed attempts with exponential backoff and jitter.
 *
 * Wiring: send entities *into* the RetryPolicy, point `next` at the thing that can fail (a
 * WorkerPool), and point that thing's `onFailure` / `onThrottle` links back at the RetryPolicy. The
 * first time an entity arrives it is a fresh request and is forwarded immediately. If it comes back
 * it is a failed attempt: after a backoff delay it is forwarded again, until `maxAttempts` attempts
 * have been made, at which point it goes to `giveUp` (or is dropped and counted).
 *
 * The attempt count lives on the entity until this policy gives up on it, so policies stack: link the inner policy's
 * `giveUp` to the outer one, and every outer attempt gets a full set of inner attempts. An entity that *succeeded* and
 * later enters the same policy again is still taken for a failed attempt.
 *
 * With a `timeout` the client also stops waiting: an attempt that has not reached an EntitySink by then counts as failed,
 * and a copy of the request is retried or given up. Servers are not told, so the original stays queued or in service. If it
 * is answered after all, the sink counts it as `late`; if it comes back failed or throttled, it is ignored.
 *
 * Delay before retry n (n = attempts made so far, starting at 1):
 * `d = min(maxDelay, baseDelay * multiplier^(n-1))`, then jitter: `none` uses d, `full` draws
 * uniformly from [0, d], `equal` draws from [d/2, d] (the AWS Architecture Blog definitions).
 */
export class RetryPolicy extends LinkedComponent {
  static readonly schema: ComponentSchema<RetryPolicy> = {
    type: "RetryPolicy",
    description: "Retries failed attempts with exponential backoff and jitter, then gives up.",
    roles: ["receiver"],
    inputs: [
      { key: "maxAttempts", type: "integer", unit: "dimensionless", min: 1, default: 3, required: false, description: "Total attempts including the first." },
      { key: "baseDelay", type: "number", unit: "time", min: 0, default: 0.1, required: false, description: "Delay before the first retry (seconds)." },
      { key: "multiplier", type: "number", unit: "dimensionless", min: 1, default: 2, required: false, description: "Backoff growth factor per retry." },
      { key: "maxDelay", type: "number", unit: "time", min: 0, required: false, description: "Cap on the delay before jitter (seconds). Uncapped if omitted." },
      { key: "jitter", type: "enum", unit: "dimensionless", options: ["none", "full", "equal"], default: "full", required: false, description: "Randomisation of each delay." },
      { key: "timeout", type: "number", unit: "time", min: 0.000001, required: false, description: "Seconds the client waits for each attempt to reach an EntitySink. Then it retries or gives up, while the abandoned attempt keeps its place in the queue or its worker. No timeout if omitted." },
    ],
    links: [
      { key: "next", description: "Where each attempt is sent (the thing that can fail).", required: true, accepts: "receiver" },
      { key: "giveUp", description: "Where entities go after exhausting maxAttempts. Dropped and counted if omitted.", required: false, accepts: "receiver" },
    ],
    outputs: [
      { key: "NumberRequests", unit: "dimensionless", description: "Fresh requests received.", get: (r) => r.requests },
      { key: "NumberAttempts", unit: "dimensionless", description: "Attempts sent to next (first attempts plus retries).", get: (r) => r.attempts },
      { key: "NumberRetries", unit: "dimensionless", description: "Retries scheduled.", get: (r) => r.retries },
      { key: "NumberTimedOut", unit: "dimensionless", description: "Attempts the client stopped waiting for (timeout).", get: (r) => r.timedOut },
      { key: "NumberGivenUp", unit: "dimensionless", description: "Requests that exhausted maxAttempts.", get: (r) => r.givenUp },
      { key: "RetryAmplification", unit: "dimensionless", description: "Attempts per fresh request: the load multiplier retries put on the downstream.", get: (r) => (r.requests === 0 ? NaN : r.attempts / r.requests) },
      { key: "Retrying", unit: "dimensionless", series: true, description: "Requests currently waiting out a backoff delay.", get: (r) => r.waiting },
    ],
  };

  private readonly attemptKey: string;
  private readonly maxAttempts: number;
  private readonly baseDelay: number;
  private readonly multiplier: number;
  private readonly maxDelay: number;
  private readonly jitter: string;
  private readonly unit: SampleProvider;
  private readonly timeoutTicks: number | undefined;
  private giveUpTarget: LinkedComponent | null = null;
  private requests = 0;
  private attempts = 0;
  private retries = 0;
  private timedOut = 0;
  private givenUp = 0;
  private waiting = 0;

  constructor(ctx: SimContext, init: ComponentInit) {
    super(ctx, init, "Idle");
    const i = init.inputs;
    this.attemptKey = `retry:${init.name}`;
    this.maxAttempts = i["maxAttempts"] as number;
    this.baseDelay = i["baseDelay"] as number;
    this.multiplier = i["multiplier"] as number;
    this.maxDelay = (i["maxDelay"] as number | undefined) ?? Infinity;
    this.jitter = i["jitter"] as string;
    this.unit = this.makeSampler({ dist: "uniform", min: 0, max: 1 }, "jitter");
    const timeout = i["timeout"] as number | undefined;
    this.timeoutTicks = timeout === undefined ? undefined : Math.max(1, ctx.kernel.secondsToTicks(timeout));
  }

  override setLink(key: string, target: LinkedComponent): void {
    if (key === "giveUp") this.giveUpTarget = target;
    else super.setLink(key, target);
  }

  override addEntity(entity: MovingEntity): void {
    this.trace(entity);
    const made = entity.attributes[this.attemptKey] as number | undefined;
    if (made === undefined) {
      this.requests++;
      entity.attributes[this.attemptKey] = 1;
      this.send(entity);
      return;
    }
    // A failed attempt came back. End it, with any inner attempt still open: the failure may come from a step after an inner policy.
    for (let a = attemptOf(entity); a !== undefined; a = a.outer) {
      if (a.client !== this) continue;
      if (!settle(entity, a)) return;
      entity.attributes[ATTEMPT] = a.outer;
    }
    if (made >= this.maxAttempts) {
      this.givenUp++;
      // Forget the count, so that a request an outer policy sends here again is fresh. Only on what is passed on: a duplicate
      // delivery of the same entity (see MessageQueue) can still come back, and must find its attempts used up.
      this.giveUpTarget?.addEntity({ ...entity, attributes: { ...entity.attributes, [this.attemptKey]: undefined } });
      return;
    }
    this.retries++;
    this.waiting++;
    this.setState("Backoff");
    this.ctx.kernel.schedule(this.secondsToTicks(this.backoff(made)), Priority.DEFAULT, () => {
      this.waiting--;
      if (this.waiting === 0) this.setState("Idle");
      entity.attributes[this.attemptKey] = made + 1;
      this.send(entity);
    });
  }

  private send(entity: MovingEntity): void {
    this.attempts++;
    const attempt: Attempt = { client: this, outer: attemptOf(entity), timedOut: false };
    if (this.timeoutTicks !== undefined) {
      const before = { ...entity.attributes }; // a retry starts from here, not from what the abandoned attempt went through
      // LOW: an answer that arrives exactly at the timeout is in time.
      attempt.timer = this.ctx.kernel.schedule(this.timeoutTicks, Priority.LOW, () => {
        attempt.timedOut = true;
        this.timedOut++;
        this.addEntity(this.ctx.copyEntity({ ...entity, attributes: before }));
      });
    }
    entity.attributes[ATTEMPT] = attempt;
    this.next?.addEntity(entity);
  }

  /** Delay in seconds before the retry that follows `made` attempts. */
  private backoff(made: number): number {
    const d = Math.min(this.maxDelay, this.baseDelay * this.multiplier ** (made - 1));
    switch (this.jitter) {
      case "full":
        return d * this.unit.nextSample();
      case "equal":
        return d / 2 + (d / 2) * this.unit.nextSample();
      default:
        return d;
    }
  }

  override resetStatistics(): void {
    super.resetStatistics();
    this.requests = 0;
    this.attempts = 0;
    this.retries = 0;
    this.timedOut = 0;
    this.givenUp = 0;
  }
}
