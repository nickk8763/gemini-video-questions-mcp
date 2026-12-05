/**
 * Limitador de janela deslizante em memória.
 *
 * LIMITAÇÃO: em serverless cada instância tem a sua própria memória; o limite é
 * "melhor esforço" por instância. Para um limite global use também uma regra de
 * Rate Limiting no Vercel Firewall (ver README).
 */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now
  ) {}

  /** Consome uma unidade da cota, se houver. */
  take(key: string): { allowed: boolean; retryAfterSec: number } {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      const retryAfterMs = this.windowMs - (t - recent[0]);
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 2000) this.prune(t);
    return { allowed: true, retryAfterSec: 0 };
  }

  /** Apenas consulta, sem consumir. */
  isBlocked(key: string): { blocked: boolean; retryAfterSec: number } {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (recent.length >= this.limit) {
      const retryAfterMs = this.windowMs - (t - recent[0]);
      return { blocked: true, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  private prune(t: number) {
    for (const [key, list] of this.hits) {
      if (!list.some((ts) => t - ts < this.windowMs)) this.hits.delete(key);
    }
  }
}

/** Limita execuções simultâneas (por instância). */
export class ConcurrencyGate {
  private active = 0;
  constructor(private readonly max: number) {}

  tryAcquire(): (() => void) | null {
    if (this.active >= this.max) return null;
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }
}
