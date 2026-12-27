import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { EventEmitter } from 'events';
import Redis from 'ioredis';
import { config } from '../config';

/**
 * Cross-process event bus. With REDIS_URL set, events are published through Redis pub/sub so that
 * several backend instances (e.g. on an HPC control node pair) deliver real-time updates; otherwise
 * it is an in-process emitter (single node).
 */
@Injectable()
export class EventBus implements OnModuleDestroy {
  private log = new Logger('EventBus');
  private local = new EventEmitter();
  private pub?: Redis;
  private sub?: Redis;
  private readonly channel = 'labx:events';

  constructor() {
    this.local.setMaxListeners(100);

    if (config.redisUrl) {
      try {
        this.pub = new Redis(config.redisUrl, { lazyConnect: false, maxRetriesPerRequest: 2 });
        this.sub = new Redis(config.redisUrl);
        this.sub.subscribe(this.channel).catch((e) => this.log.warn('Redis subscribe failed: ' + e.message));
        this.sub.on('message', (_c, msg) => {
          try {
            const { event, payload } = JSON.parse(msg);

            this.local.emit(event, payload);
          } catch {}
        });
        this.pub.on('error', (e) => this.log.warn('Redis: ' + e.message));
        this.sub.on('error', () => undefined);
        this.log.log('Using Redis event bus');
      } catch (error) {
        this.log.warn('Redis unavailable, using in-process events');
        this.pub = this.sub = undefined;
      }
    }
  }

  emit(event: string, payload: any) {
    if (this.pub && this.pub.status === 'ready') {
      this.pub.publish(this.channel, JSON.stringify({ event, payload })).catch(() => this.local.emit(event, payload));
    } else {
      this.local.emit(event, payload);
    }
  }

  on(event: string, fn: (payload: any) => void) {
    this.local.on(event, fn);
  }

  onModuleDestroy() {
    this.pub?.disconnect();
    this.sub?.disconnect();
  }
}
