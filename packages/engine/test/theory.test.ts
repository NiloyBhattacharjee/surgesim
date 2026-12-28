import { describe, expect, it } from "vitest";
import { out, queueingModel, run } from "./helpers.js";

function expectCiContains(r: ReturnType<typeof run>, id: string, theory: number) {
  const o = out(r, id);
  expect(o.ci95, `${id} CI`).not.toBeNull();
  const { low, high } = o.ci95!;
  expect(low, `${id}: CI [${low}, ${high}] vs theory ${theory}`).toBeLessThanOrEqual(theory);
  expect(high, `${id}: CI [${low}, ${high}] vs theory ${theory}`).toBeGreaterThanOrEqual(theory);
}

describe("M/M/1 validation (lambda=0.8, mu=1)", () => {
  const r = run(
    queueingModel({ lambda: 0.8, service: { dist: "exponential", mean: 1 }, duration: 60_000, warmUp: 5_000, replications: 20, seed: 2024 }),
  );

  it("95% CIs contain the theoretical utilisation, Lq, Wq and W", () => {
    expectCiContains(r, "server.Utilisation", 0.8);
    expectCiContains(r, "queue.AverageQueueLength", 3.2);
    expectCiContains(r, "queue.AverageQueueTime", 4.0);
    expectCiContains(r, "sink.mean", 5.0);
  });

  it("time in system is exponential with rate 0.2 (p50, p95, p99)", () => {
    expect(out(r, "sink.p50").mean!).toBeCloseTo(3.466, 0); // within 0.5
    expect(Math.abs(out(r, "sink.p50").mean! - 3.466) / 3.466).toBeLessThan(0.03);
    expect(Math.abs(out(r, "sink.p95").mean! - 14.979) / 14.979).toBeLessThan(0.04);
    expect(Math.abs(out(r, "sink.p99").mean! - 23.026) / 23.026).toBeLessThan(0.06);
  });
});

describe("client timeouts validation (nothing queues, service Exp(1 s), timeout 1 s, 3 attempts)", () => {
  // Every attempt misses the timeout on its own with p = P(S > 1) = e^-1, so a request is answered in time with probability
  // 1 - p^3 and costs 1 + p + p^2 = (1 - p^3) / (1 - p) attempts.
  const p = Math.exp(-1);
  const requests = 5000;
  const r = run({
    version: 1,
    settings: { duration: 100, replications: 20, seed: 2024 }, // the last request arrives at t=50, so everything drains
    components: [
      { type: "EntityGenerator", name: "gen", inputs: { interArrivalTime: 0.01, maxNumber: requests }, links: { next: "client" } },
      { type: "RetryPolicy", name: "client", inputs: { maxAttempts: 3, timeout: 1 }, links: { next: "pool" } },
      { type: "WorkerPool", name: "pool", inputs: { concurrency: 100_000, serviceTime: { dist: "exponential", mean: 1 } }, links: { next: "ok" } },
      { type: "EntitySink", name: "ok" },
    ],
  });

  it("95% CIs contain the requests answered in time and the retry amplification", () => {
    expectCiContains(r, "ok.count", requests * (1 - p ** 3));
    expectCiContains(r, "client.RetryAmplification", (1 - p ** 3) / (1 - p));
  });

  it("every request is answered in time or given up, and every attempt is answered in time or late", () => {
    for (const { outputs: o } of r.replications) {
      expect(o["client.NumberRequests"]).toBe(o["ok.count"]! + o["client.NumberGivenUp"]!);
      expect(o["client.NumberAttempts"]).toBe(o["ok.count"]! + o["ok.late"]!);
    }
  });
});

describe("M/M/c validation (lambda=4, mu=1, c=5)", () => {
  const r = run(
    queueingModel({ lambda: 4, service: { dist: "exponential", mean: 1 }, capacity: 5, duration: 20_000, warmUp: 2_000, replications: 20, seed: 99 }),
  );

  it("95% CIs contain utilisation 0.8, Lq 2.2165, Wq 0.5541, W 1.5541", () => {
    expectCiContains(r, "server.Utilisation", 0.8);
    expectCiContains(r, "queue.AverageQueueLength", 2.2165);
    expectCiContains(r, "queue.AverageQueueTime", 0.5541);
    expectCiContains(r, "sink.mean", 1.5541);
  });
});
