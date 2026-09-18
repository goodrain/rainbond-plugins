import type { EventStore } from "../stores/event-store.js";

export interface EventSequenceAllocator {
  next(runId: string, tenantId: string): Promise<number>;
}

export interface BlockEventSequenceAllocatorOptions {
  blockSize?: number;
}

interface CachedBlock {
  next: number;
  end: number;
}

export class BlockEventSequenceAllocator implements EventSequenceAllocator {
  private readonly blockSize: number;
  private readonly blocks = new Map<string, CachedBlock>();
  private readonly pendingReservations = new Map<string, Promise<CachedBlock>>();

  constructor(
    private readonly eventStore: EventStore,
    options: BlockEventSequenceAllocatorOptions = {}
  ) {
    this.blockSize = options.blockSize ?? 512;
    if (!Number.isInteger(this.blockSize) || this.blockSize <= 0) {
      throw new Error(
        `BlockEventSequenceAllocator: blockSize must be positive, got ${this.blockSize}`
      );
    }
  }

  async next(runId: string, tenantId: string): Promise<number> {
    const key = `${tenantId}:${runId}`;
    const cached = this.blocks.get(key);
    if (cached && cached.next <= cached.end) {
      const sequence = cached.next;
      cached.next += 1;
      return sequence;
    }

    let reservation = this.pendingReservations.get(key);
    if (!reservation) {
      reservation = this.eventStore
        .reserveSequences(runId, tenantId, this.blockSize)
        .then(({ start, end }) => ({ next: start, end }));
      this.pendingReservations.set(key, reservation);
    }

    const block = await reservation;
    if (this.pendingReservations.get(key) === reservation) {
      this.pendingReservations.delete(key);
    }
    this.blocks.set(key, block);
    return this.next(runId, tenantId);
  }
}
