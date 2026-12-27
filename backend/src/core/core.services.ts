import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EventBus } from '../common/events';
import { AuditLog, Notification, ResourceQuota, SystemSetting, User } from '../entities';

/** The three resource grades. Users start in the first; an administrator moves them up (on request or directly). */
export const GRADE_IDS = ['basic', 'standard', 'advanced'] as const;
export type GradeId = (typeof GRADE_IDS)[number];

export interface Grade {
  id: GradeId;
  name: string;
  /** CPUs, memory and GPUs a user may hold at once across their kernel servers and jobs */
  cpu: number;
  memoryMb: number;
  gpus: number;
  /** total size of the projects the user owns */
  storageMb: number;
  maxConcurrentJobs: number;
  maxWorkspaces: number;
  workspaceTimeLimitMin: number;
  jobTimeLimitMin: number;
}

export const DEFAULT_GRADES: Grade[] = [
  {
    id: 'basic',
    name: 'Basic',
    cpu: 2,
    memoryMb: 4096,
    gpus: 0,
    storageMb: 5120,
    maxConcurrentJobs: 2,
    maxWorkspaces: 2,
    workspaceTimeLimitMin: 240,
    jobTimeLimitMin: 720,
  },
  {
    id: 'standard',
    name: 'Standard',
    cpu: 4,
    memoryMb: 16384,
    gpus: 1,
    storageMb: 20480,
    maxConcurrentJobs: 4,
    maxWorkspaces: 2,
    workspaceTimeLimitMin: 480,
    jobTimeLimitMin: 1440,
  },
  {
    id: 'advanced',
    name: 'Advanced',
    cpu: 16,
    memoryMb: 65536,
    gpus: 2,
    storageMb: 102400,
    maxConcurrentJobs: 8,
    maxWorkspaces: 4,
    workspaceTimeLimitMin: 1440,
    jobTimeLimitMin: 4320,
  },
];

const GRADE_NUMBERS: (keyof Grade)[] = [
  'cpu',
  'memoryMb',
  'gpus',
  'storageMb',
  'maxConcurrentJobs',
  'maxWorkspaces',
  'workspaceTimeLimitMin',
  'jobTimeLimitMin',
];

/** Validate grades sent by an administrator (always the three ids, in order) */
export function sanitizeGrades(input: any): Grade[] {
  if (!Array.isArray(input)) throw new BadRequestException('grades must be a list');

  return DEFAULT_GRADES.map((def) => {
    const g = input.find((x: any) => x?.id === def.id) || {};
    const out: any = {
      id: def.id,
      name:
        String(g.name ?? def.name)
          .trim()
          .slice(0, 32) || def.name,
    };

    for (const k of GRADE_NUMBERS) {
      const v = Number(g[k] ?? def[k]);
      const min = k === 'gpus' ? 0 : k === 'cpu' ? 0.25 : 1;

      if (!Number.isFinite(v) || v < min || v > 1e7) throw new BadRequestException(`${def.name}: invalid ${k}`);

      out[k] = k === 'cpu' ? Math.round(v * 100) / 100 : Math.round(v);
    }

    return out as Grade;
  });
}

export type Quota = Omit<ResourceQuota, 'userId'> & { custom: boolean; grade: GradeId; gradeName: string };

export const DEFAULT_SETTINGS: Record<string, any> = {
  /** UI language for the whole platform: en | ru. Only administrators can change it. */
  language: 'en',
  siteName: 'LabX',
  registrationOpen: true,
  announcement: '',
  /** Resource grades (see Grade); a user's limits are their grade's, unless an administrator set an individual quota */
  grades: DEFAULT_GRADES,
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
    @InjectRepository(User) private users: Repository<User>,
  ) {}

  async all(): Promise<Record<string, any>> {
    if (this.cache) return this.cache;

    const rows = await this.repo.find();
    const out = { ...DEFAULT_SETTINGS };

    for (const r of rows) out[r.key] = r.value;

    // the platform was renamed: a name saved before then (the old default) becomes the new one
    if (out.siteName === 'PyLab') out.siteName = DEFAULT_SETTINGS.siteName;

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
      language: s.language,
      siteName: s.siteName,
      registrationOpen: s.registrationOpen,
      announcement: s.announcement,
      guestAccess: s.guestAccess,
    };
  }

  async grades(): Promise<Grade[]> {
    const g = await this.get<Grade[]>('grades');

    try {
      return sanitizeGrades(g);
    } catch {
      return DEFAULT_GRADES;
    }
  }

  async grade(id: string | null | undefined): Promise<Grade> {
    const all = await this.grades();

    return all.find((g) => g.id === id) || all[0];
  }

  /** The user's limits: their grade's, or an individual quota set by an administrator */
  async quotaFor(userId: string): Promise<Quota> {
    const [q, user] = await Promise.all([
      this.quotas.findOne({ where: { userId } }),
      this.users.findOne({ where: { id: userId }, select: ['id', 'grade'] }),
    ]);
    const g = await this.grade(user?.grade);
    const base = { grade: g.id, gradeName: g.name };

    if (q) {
      const { userId: _, ...rest } = q;

      return { ...rest, ...base, custom: true };
    }

    const { id: _id, name: _name, ...limits } = g;

    return { ...limits, ...base, custom: false };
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

/** Rows per insert when notifying many people */
const NOTIFY_BATCH = 500;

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

  /** One notification per person, inserted in batches (a broadcast to every user is a few queries, not one per user) */
  async notifyMany(userIds: string[], n: { type: string; title: string; body?: string; link?: string }) {
    const ids = [...new Set(userIds)];

    for (let i = 0; i < ids.length; i += NOTIFY_BATCH) {
      const rows = ids
        .slice(i, i + NOTIFY_BATCH)
        .map((userId) => this.repo.create({ userId, ...n, body: n.body ?? '', link: n.link ?? null }));
      const saved = await this.repo.save(rows, { chunk: NOTIFY_BATCH });

      for (const notification of saved) this.bus.emit('notification', { userId: notification.userId, notification });
    }
  }

  /** Notify every user @mentioned in a text (except the author) */
  async notifyMentions(
    text: string,
    authorId: string,
    n: { type: string; title: string; body?: string; link?: string },
  ) {
    const names = Array.from(
      new Set((text.match(/(^|[^\w@])@([a-zA-Z0-9_.-]{2,64})/g) || []).map((m) => m.replace(/^[^@]*@/, ''))),
    );

    if (!names.length) return;

    const found = await this.users.find({ where: { username: In(names) } });

    await this.notifyMany(
      found.filter((user) => user.id !== authorId).map((user) => user.id),
      n,
    );
  }

  async broadcast(n: { type: string; title: string; body?: string; link?: string }) {
    const all = await this.users.find({ select: ['id'], where: { status: 'active' } });

    await this.notifyMany(
      all.map((user) => user.id),
      n,
    );
  }
}
