// ---------------------------------------------------------------------------
// Minimal Prometheus-compatible metrics registry
// ---------------------------------------------------------------------------

export type MetricType = "counter" | "gauge" | "histogram";

export interface MetricLabel {
  [key: string]: string;
}

interface MetricEntry {
  name: string;
  help: string;
  type: MetricType;
  labels: MetricLabel;
  value: number;
}

class MetricsRegistry {
  private metrics = new Map<string, MetricEntry>();

  private key(name: string, labels: MetricLabel): string {
    const sorted = Object.entries(labels)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}="${v}"`)
      .join(",");
    return sorted ? `${name}{${sorted}}` : name;
  }

  /**
   * Register or get a counter. Counters only go up.
   */
  counter(name: string, help: string, labels: MetricLabel = {}): {
    inc(amount?: number): void;
    get(): number;
  } {
    const k = this.key(name, labels);
    if (!this.metrics.has(k)) {
      this.metrics.set(k, { name, help, type: "counter", labels, value: 0 });
    }
    const entry = this.metrics.get(k)!;
    return {
      inc: (amount = 1) => { entry.value += amount; },
      get: () => entry.value,
    };
  }

  /**
   * Register or get a gauge. Gauges can go up or down.
   */
  gauge(name: string, help: string, labels: MetricLabel = {}): {
    set(value: number): void;
    inc(amount?: number): void;
    dec(amount?: number): void;
    get(): number;
  } {
    const k = this.key(name, labels);
    if (!this.metrics.has(k)) {
      this.metrics.set(k, { name, help, type: "gauge", labels, value: 0 });
    }
    const entry = this.metrics.get(k)!;
    return {
      set: (v) => { entry.value = v; },
      inc: (amount = 1) => { entry.value += amount; },
      dec: (amount = 1) => { entry.value -= amount; },
      get: () => entry.value,
    };
  }

  /**
   * Observe a histogram value. Stored as sum/count/buckets.
   */
  histogram(
    name: string,
    help: string,
    buckets: number[] = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
    labels: MetricLabel = {},
  ): {
    observe(value: number): void;
    getSum(): number;
    getCount(): number;
  } {
    const sumKey = this.key(`${name}_sum`, labels);
    const countKey = this.key(`${name}_count`, labels);

    if (!this.metrics.has(sumKey)) {
      this.metrics.set(sumKey, { name: `${name}_sum`, help: `${help} (sum)`, type: "histogram", labels, value: 0 });
      this.metrics.set(countKey, { name: `${name}_count`, help: `${help} (count)`, type: "histogram", labels, value: 0 });
      for (const b of buckets) {
        const bKey = this.key(`${name}_bucket`, { ...labels, le: String(b) });
        this.metrics.set(bKey, { name: `${name}_bucket`, help, type: "histogram", labels: { ...labels, le: String(b) }, value: 0 });
      }
      const infKey = this.key(`${name}_bucket`, { ...labels, le: "+Inf" });
      this.metrics.set(infKey, { name: `${name}_bucket`, help, type: "histogram", labels: { ...labels, le: "+Inf" }, value: 0 });
    }

    const sumEntry = this.metrics.get(sumKey)!;
    const countEntry = this.metrics.get(countKey)!;

    return {
      observe: (value: number) => {
        sumEntry.value += value;
        countEntry.value += 1;
        for (const b of buckets) {
          const bKey = this.key(`${name}_bucket`, { ...labels, le: String(b) });
          if (value <= b) {
            this.metrics.get(bKey)!.value += 1;
          }
        }
        const infKey = this.key(`${name}_bucket`, { ...labels, le: "+Inf" });
        this.metrics.get(infKey)!.value += 1;
      },
      getSum: () => sumEntry.value,
      getCount: () => countEntry.value,
    };
  }

  /**
   * Render all metrics in Prometheus text format.
   */
  renderText(): string {
    const lines: string[] = [];
    const seen = new Set<string>();

    for (const [key, entry] of this.metrics.entries()) {
      const metaKey = `${entry.name}:${entry.type}`;
      if (!seen.has(metaKey)) {
        lines.push(`# HELP ${entry.name} ${entry.help}`);
        lines.push(`# TYPE ${entry.name} ${entry.type}`);
        seen.add(metaKey);
      }
      lines.push(`${key} ${entry.value}`);
    }

    return lines.join("\n") + "\n";
  }

  /**
   * Snapshot all metrics as a plain object (for JSON export / tests).
   */
  snapshot(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const [key, entry] of this.metrics.entries()) {
      result[key] = entry.value;
    }
    return result;
  }

  /** Reset all metrics (useful in tests). */
  reset(): void {
    this.metrics.clear();
  }
}

export const registry = new MetricsRegistry();
