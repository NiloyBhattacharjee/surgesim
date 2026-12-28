import { LinkedComponent, type ComponentInit, type MovingEntity, type SimContext } from "../model/index.js";
import { ExactPercentileTracker, StreamingPercentileTracker, type PercentileTracker } from "../stats/index.js";
import type { ComponentSchema } from "../schema/index.js";
import { settle } from "./retry-policy.js";

/**
 * Consumes entities and records each one's time in system (now - creation time). An answer to an attempt that a
 * RetryPolicy with a `timeout` had stopped waiting for is only counted as `late`.
 */
export class EntitySink extends LinkedComponent {
  static readonly schema: ComponentSchema<EntitySink> = {
    type: "EntitySink",
    description: "Consumes entities and records their time in system.",
    roles: ["receiver"],
    inputs: [
      { key: "percentiles", type: "enum", unit: "dimensionless", options: ["exact", "streaming"], default: "exact", required: false, description: "exact stores every time in system; streaming uses a t-digest in constant memory (approximate p50/p95/p99) for long or high-rate runs." },
    ],
    links: [],
    outputs: [
      { key: "count", unit: "dimensionless", description: "Entities received.", get: (s) => s.times.count },
      { key: "mean", unit: "time", description: "Mean time in system.", get: (s) => s.times.mean() },
      { key: "p50", unit: "time", description: "Median time in system.", get: (s) => s.times.percentile(50) },
      { key: "p95", unit: "time", description: "95th percentile time in system.", get: (s) => s.times.percentile(95) },
      { key: "p99", unit: "time", description: "99th percentile time in system.", get: (s) => s.times.percentile(99) },
      { key: "late", unit: "dimensionless", description: "Answers that arrived after the client had stopped waiting for them (RetryPolicy timeout). Not in count, mean or the percentiles.", get: (s) => s.late },
    ],
  };

  private readonly times: PercentileTracker;
  private late = 0;

  constructor(ctx: SimContext, init: ComponentInit) {
    super(ctx, init, "Idle");
    this.times = init.inputs["percentiles"] === "streaming" ? new StreamingPercentileTracker() : new ExactPercentileTracker();
  }

  override addEntity(entity: MovingEntity): void {
    this.noteAdded(entity);
    const k = this.ctx.kernel;
    if (settle(entity)) this.times.add(k.ticksToSeconds(k.currentTick - entity.createdAt));
    else this.late++;
    this.noteCompleted();
  }

  override resetStatistics(): void {
    super.resetStatistics();
    this.times.reset();
    this.late = 0;
  }
}
