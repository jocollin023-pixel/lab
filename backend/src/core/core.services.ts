import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EventBus } from '../common/events';
import { AuditLog, Notification, ResourceQuota, SystemSetting, User } from '../entities';

export const DEFAULT_SETTINGS: Record<string, any> = {
  /** UI language for the whole platform: en | ru. Only administrators can change it. */
  language: 'en',
  siteName: 'PyLab',
  registrationOpen: true,
  announcement: '',
  /** Quota applied to users without an individual quota */
  defaultQuota: {
    cpu: 2, memoryMb: 4096, storageMb: 10240, maxConcurrentJobs: 4, maxWorkspaces: 2,
    workspaceTimeLimitMin: 480, jobTimeLimitMin: 1440,
  },
  /** Allow logged-out visitors to browse public projects and the forum */
  guestAccess: true,
  /**
   * Open the terminal even though user code cannot be isolated on this server (no bubblewrap: Windows, macOS…).
   * Terminal users can then read and change everything the platform's OS account can. Only for trusted users.
   */
  allowUnsandboxedTerminal: false,
};

@Injectable()
export class SettingsService {
  private cache: Record<string, any> | null = null;
  constructor(
    @InjectRepository(SystemSetting) private repo: Repository<SystemSetting>,
    @InjectRepository(ResourceQuota) private quotas: Repository<ResourceQuota>,
  ) {}

  async all(): Promise<Record<string, any>> {
    if (this.cache) return this.cache;
    const rows = await this.repo.find();
    const out = { ...DEFAULT_SETTINGS };
    for (const r of rows) out[r.key] = r.value;
    this.cache = out;
    return out;
  }

  async get<T = any>(key: string): Promise<T> {
    return (await this.all())[key];
  }

  async set(values: Record<string, any>) {
    for (const [key, value] of Object.entries(values)) {
      if (!(key in DEFAULT_SETTINGS)) continue;
      await this.repo.save({ key, value });
    }
    this.cache = null;
    return this.all();
  }

  async publicSettings() {
    const s = await this.all();
    return {
      language: s.language, siteName: s.siteName, registrationOpen: s.registrationOpen,
      announcement: s.announcement, guestAccess: s.guestAccess,
    };
  }

  async quotaFor(userId: string): Promise<Omit<ResourceQuota, 'userId'> & { custom: boolean }> {
    const q = await this.quotas.findOne({ where: { userId } });
    if (q) return { ...q, custom: true };
    return { ...(await this.get('defaultQuota')), custom: false };
  }
}

@Injectable()
export class AuditService {
  private log = new Logger('Audit');
  constructor(@InjectRepository(AuditLog) private repo: Repository<AuditLog>) {}

  record(
    actor: { id: string; username: string } | null | undefined,
    action: string,
    target = '',
    meta: Record<string, any> = {},
    ip?: string,
  ) {
    this.repo
      .insert({ userId: actor?.id ?? null, username: actor?.username ?? null, action, target, meta, ip: ip ?? null })
      .catch((e) => this.log.warn('audit insert failed: ' + e.message));
  }
}

@Injectable()
export class NotificationsService {
  constructor(
    @InjectRepository(Notification) private repo: Repository<Notification>,
    @InjectRepository(User) private users: Repository<User>,
    private bus: EventBus,
  ) {}

  async notify(userId: string, n: { type: string; title: string; body?: string; link?: string }) {
    const saved = await this.repo.save(this.repo.create({ userId, ...n, body: n.body ?? '', link: n.link ?? null }));
    this.bus.emit('notification', { userId, notification: saved });
    return saved;
  }

  async notifyMany(userIds: string[], n: { type: string; title: string; body?: string; link?: string }) {
    for (const id of new Set(userIds)) await this.notify(id, n);
  }

  /** Notify every user @mentioned in a text (except the author) */
  async notifyMentions(text: string, authorId: string, n: { type: string; title: string; body?: string; link?: string }) {
    const names = Array.from(new Set((text.match(/(^|[^\w@])@([a-zA-Z0-9_.-]{2,64})/g) || []).map((m) => m.replace(/^[^@]*@/, ''))));
    if (!names.length) return;
    const found = await this.users.find({ where: { username: In(names) } });
    await this.notifyMany(found.filter((u) => u.id !== authorId).map((u) => u.id), n);
  }

  async broadcast(n: { type: string; title: string; body?: string; link?: string }) {
    const all = await this.users.find({ select: ['id'], where: { status: 'active' } });
    await this.notifyMany(all.map((u) => u.id), n);
  }
}
