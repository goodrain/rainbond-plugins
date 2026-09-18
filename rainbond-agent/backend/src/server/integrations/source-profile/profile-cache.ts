/**
 * TTL 缓存 + in-flight 去重 + 并发信号量。
 * 给只读源码画像工具用：同 (url,ref) 短期复用结果，避免重复 clone；
 * 限制同时 clone 数，防高并发瞬时堆盘（§6.1.1）。
 */

interface CacheEntry<T> {
  value: T;
  expireAt: number;
}

export class TtlCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();
  private readonly inflight = new Map<string, Promise<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = () => Date.now()
  ) {}

  async getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.map.get(key);
    if (hit && hit.expireAt > this.now()) {
      return hit.value;
    }
    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }
    const promise = load()
      .then((value) => {
        this.map.set(key, { value, expireAt: this.now() + this.ttlMs });
        this.inflight.delete(key);
        return value;
      })
      .catch((err) => {
        this.inflight.delete(key);
        throw err;
      });
    this.inflight.set(key, promise);
    return promise;
  }

  /** 仅供测试 / 主动失效 */
  clear(): void {
    this.map.clear();
    this.inflight.clear();
  }
}

/** 简单计数信号量：限制并发执行数，超出排队。 */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) {
        next();
      }
    }
  }
}
