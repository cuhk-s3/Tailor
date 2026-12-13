import type {ModelRuntime} from "@earendil-works/pi-coding-agent";

export class ModelBudget {
  readonly limitUsd: number;
  private providerUsd = 0;
  private estimatedUsd = 0;
  private unpricedCalls = 0;

  constructor(limitUsd: number) {
    if (!Number.isFinite(limitUsd) || limitUsd <= 0) throw new Error("Expected a positive USD budget");
    this.limitUsd = limitUsd;
  }

  get stopReason() {
    if (this.unpricedCalls) return "model cost unavailable";
    if (this.providerUsd + this.estimatedUsd >= this.limitUsd) return "USD limit reached";
  }

  status() {
    const spentUsd = this.providerUsd + this.estimatedUsd;
    return {
      limitUsd: this.limitUsd,
      spentUsd,
      remainingUsd: this.unpricedCalls ? null : Math.max(0, this.limitUsd - spentUsd),
      providerUsd: this.providerUsd,
      estimatedUsd: this.estimatedUsd,
      unpricedCalls: this.unpricedCalls,
      stopReason: this.stopReason
    };
  }

  attach(runtime: ModelRuntime, sessionClosed: () => boolean) {
    const stream = runtime.streamSimple.bind(runtime);
    let pending = false;
    runtime.streamSimple = (model, context, options) => {
      if (sessionClosed() || this.stopReason) throw new Error(this.stopReason ?? "Experiment closed");
      // Virtual routes call this method again with the concrete provider model.
      if (model.api === "pi-virtual") return stream(model, context, options);
      if (pending) throw new Error("Waiting for the outstanding model request cost");
      const response = stream(model, context, options);
      pending = true;
      void response.result().then(
          ({usage}) => {
            pending = false;
            const {total, totalFromProvider} = usage.cost;
            if (!Number.isFinite(total) || total < 0)
              this.unpricedCalls++;
            else if (totalFromProvider)
              this.providerUsd += total;
            else if (
                total > 0 ||
                (usage.totalTokens > 0 &&
                 Object.values(model.cost).some(rate => typeof rate === "number" && rate > 0)))
              this.estimatedUsd += total;
            else
              this.unpricedCalls++;
          },
          () => {
            pending = false;
            this.unpricedCalls++;
          });
      return response;
    };
  }
}
