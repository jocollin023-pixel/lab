import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuthUser, invalidateUserCache } from '../common/auth';
import { localGpus, parseGpuIds, pickGpus } from '../compute/gpus';
import { AuditService, GRADE_IDS, GradeId, NotificationsService, Quota, SettingsService } from '../core/core.services';
import { GradeRequest, Job, User, Workspace } from '../entities';
import { ProjectsService } from '../projects/projects.service';

const ACTIVE_WS = ['starting', 'running'];
const ACTIVE_JOBS = ['queued', 'running'];
const fmtMem = (mb: number) => (mb >= 1024 ? `${Math.round((mb / 1024) * 10) / 10} GB` : `${mb} MB`);

export interface Request {
  cpu: number;
  memoryMb: number;
  gpus: number;
}

/**
 * Resource grades in practice:
 *  - a grade's CPU, memory and GPUs are what a user may hold at once across their kernel servers and jobs
 *    (each reserves what it was started with until it stops);
 *  - storage is the total size of the projects the user owns: nothing runs while it is over the limit;
 *  - GPUs on the local host are whole devices handed out to kernel servers and jobs;
 *  - users ask for a higher grade; administrators approve or reject.
 */
@Injectable()
export class ResourcesService {
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    @InjectRepository(Workspace) private workspaces: Repository<Workspace>,
    @InjectRepository(Job) private jobs: Repository<Job>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(GradeRequest) private requests: Repository<GradeRequest>,
    private settings: SettingsService,
    private projects: ProjectsService,
    private notifications: NotificationsService,
    private audit: AuditService,
  ) {}

  /** Run reservations one at a time, so two starts cannot both take the last CPU or GPU */
  serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.catch(() => undefined).then(fn);

    this.lock = run;

    return run;
  }

  /** Storage the user's projects take (cached in ProjectsService) */
  storageBytes(userId: string, fresh = false): Promise<number> {
    return this.projects.userStorageBytes(userId, fresh);
  }

  /** What the user holds right now (kernel servers and jobs that have not finished) */
  async allocated(userId: string) {
    const [ws, jobs] = await Promise.all([
      this.workspaces.find({ where: { userId, status: In(ACTIVE_WS) } }),
      this.jobs.find({ where: { userId, status: In(ACTIVE_JOBS) } }),
    ]);
    const all = [...ws, ...jobs];

    return {
      cpu: Math.round(all.reduce((n, x) => n + (x.cpu || 0), 0) * 100) / 100,
      memoryMb: all.reduce((n, x) => n + (x.memoryMb || 0), 0),
      gpus: all.reduce((n, x) => n + (x.gpus || 0), 0),
      workspaces: ws.length,
      jobs: jobs.length,
    };
  }

  /** GPU devices of the local host held by running kernel servers and jobs */
  private async heldGpus(): Promise<Set<number>> {
    const [ws, jobs] = await Promise.all([
      this.workspaces.find({ where: { status: In(ACTIVE_WS), provider: 'local' }, select: ['id', 'gpuIds'] }),
      this.jobs.find({ where: { status: In(ACTIVE_JOBS), provider: 'local' }, select: ['id', 'gpuIds'] }),
    ]);

    return new Set([...ws, ...jobs].flatMap((x) => parseGpuIds(x.gpuIds)));
  }

  /**
   * Check that the user may start something of this size; on the local host also choose its GPUs.
   * Call inside serialize() and save the workspace / job (with gpuIds) before it returns.
   */
  /** Nothing runs while the user's projects are over the grade's storage */
  async assertStorage(userId: string, quota: Quota, fresh = false) {
    const storage = await this.storageBytes(userId, fresh);

    if (storage > quota.storageMb * 1048576) {
      throw new ForbiddenException(
        `Storage limit reached (${fmtMem(quota.storageMb)} in your ${quota.gradeName} grade). Delete files or request a higher grade.`,
      );
    }
  }

  async reserve(userId: string, quota: Quota, req: Request, local: boolean): Promise<{ gpuIds: number[] }> {
    await this.assertStorage(userId, quota, true);

    const used = await this.allocated(userId);
    const over = (what: string, inUse: string, limit: string) =>
      new ForbiddenException(
        `Not enough ${what} left in your ${quota.gradeName} grade: ${inUse} of ${limit} in use by your kernel servers and jobs. Stop one, ask for less, or request a higher grade.`,
      );

    if (used.cpu + req.cpu > quota.cpu + 1e-9) throw over('CPU', `${used.cpu}`, `${quota.cpu} CPUs`);

    if (used.memoryMb + req.memoryMb > quota.memoryMb)
      throw over('memory', fmtMem(used.memoryMb), fmtMem(quota.memoryMb));

    if (req.gpus > 0 && used.gpus + req.gpus > quota.gpus) {
      throw quota.gpus === 0
        ? new ForbiddenException(`Your ${quota.gradeName} grade has no GPUs. Request a higher grade to use them.`)
        : over('GPUs', `${used.gpus}`, `${quota.gpus}`);
    }

    if (!local || req.gpus === 0) return { gpuIds: [] };

    const gpus = await localGpus();

    if (!gpus.length) throw new BadRequestException('This server has no GPUs.');

    const ids = pickGpus(gpus, await this.heldGpus(), req.gpus);

    if (!ids)
      throw new ForbiddenException(
        `All GPUs on this server are in use right now (${gpus.length} in total). Try again later.`,
      );

    return { gpuIds: ids };
  }

  /** Everything the Resources page shows */
  async overview(userId: string) {
    const [user, quota, grades, used, storage, requests, gpus] = await Promise.all([
      this.users.findOne({ where: { id: userId } }),
      this.settings.quotaFor(userId),
      this.settings.grades(),
      this.allocated(userId),
      this.storageBytes(userId, true),
      this.requests.find({ where: { userId }, order: { createdAt: 'DESC' }, take: 10 }),
      localGpus(),
    ]);

    return {
      grade: user?.grade || 'basic',
      quota,
      grades,
      usage: { ...used, storageBytes: storage },
      requests,
      serverGpus: gpus.length,
    };
  }

  /* ------------------------------------------------------------ upgrade requests */

  async requestUpgrade(user: AuthUser, body: any) {
    const u = await this.users.findOne({ where: { id: user.id } });

    if (!u) throw new NotFoundException();

    const to = String(body?.toGrade || '') as GradeId;
    const from = (GRADE_IDS.includes(u.grade as GradeId) ? u.grade : 'basic') as GradeId;

    if (!GRADE_IDS.includes(to)) throw new BadRequestException('Unknown grade');

    if (GRADE_IDS.indexOf(to) <= GRADE_IDS.indexOf(from))
      throw new BadRequestException('Choose a grade higher than your current one');

    const reason = String(body?.reason || '')
      .trim()
      .slice(0, 2000);

    if (reason.length < 5) throw new BadRequestException('Tell the administrators what you need the resources for');

    if (await this.requests.count({ where: { userId: u.id, status: 'pending' } }))
      throw new BadRequestException('You already have a pending request');

    const request = await this.requests.save(
      this.requests.create({ userId: u.id, fromGrade: from, toGrade: to, reason }),
    );
    const grades = await this.settings.grades();
    const name = (id: string) => grades.find((grade) => grade.id === id)?.name || id;
    const admins = await this.users.find({ where: { role: 'admin', status: 'active' }, select: ['id'] });

    await this.notifications.notifyMany(
      admins.map((user) => user.id),
      {
        type: 'grade_request',
        title: `${u.username} requests the ${name(to)} grade`,
        body: reason.slice(0, 300),
        link: '/admin?tab=grades',
      },
    );
    this.audit.record(user, 'grade.request', u.username, { from, to });

    return request;
  }

  async cancel(user: AuthUser, id: string) {
    const request = await this.requests.findOne({ where: { id, userId: user.id } });

    if (!request) throw new NotFoundException();

    if (request.status !== 'pending') throw new BadRequestException('This request was already decided');

    await this.requests.update(id, { status: 'cancelled', decidedAt: new Date() });

    return { ok: true };
  }

  listRequests(status?: string) {
    return this.requests.find({
      where: status && status !== 'all' ? { status: status as any } : {},
      relations: ['user'],
      order: { createdAt: 'DESC' },
      take: 200,
    });
  }

  async decide(admin: AuthUser, id: string, approve: boolean, note: string) {
    const request = await this.requests.findOne({ where: { id } });

    if (!request) throw new NotFoundException();

    if (request.status !== 'pending') throw new BadRequestException('This request was already decided');

    await this.requests.update(id, {
      status: approve ? 'approved' : 'rejected',
      adminNote: String(note || '').slice(0, 2000),
      decidedById: admin.id,
      decidedAt: new Date(),
    });

    if (approve) await this.setGrade(admin, request.userId, request.toGrade, false);

    const g = await this.settings.grade(request.toGrade);

    await this.notifications.notify(request.userId, {
      type: 'grade_decision',
      title: approve
        ? `Your request for the ${g.name} grade was approved`
        : `Your request for the ${g.name} grade was declined`,
      body: note || '',
      link: '/resources',
    });
    this.audit.record(admin, approve ? 'grade.approve' : 'grade.reject', request.userId, { to: request.toGrade });

    return this.requests.findOne({ where: { id }, relations: ['user'] });
  }

  /** Move a user to a grade (administrators). A pending request for that grade or lower is settled. */
  async setGrade(admin: AuthUser, userId: string, grade: string, record = true) {
    if (!GRADE_IDS.includes(grade as GradeId)) throw new BadRequestException('Unknown grade');

    const user = await this.users.findOne({ where: { id: userId } });

    if (!user) throw new NotFoundException();

    await this.users.update(userId, { grade });
    invalidateUserCache(userId);

    if (record) {
      const pending = await this.requests.find({ where: { userId, status: 'pending' } });

      for (const request of pending) {
        if (GRADE_IDS.indexOf(request.toGrade as GradeId) <= GRADE_IDS.indexOf(grade as GradeId)) {
          await this.requests.update(request.id, {
            status: 'approved',
            adminNote: 'Grade changed by an administrator',
            decidedById: admin.id,
            decidedAt: new Date(),
          });
        }
      }

      this.audit.record(admin, 'grade.set', user.username, { grade });

      const g = await this.settings.grade(grade);

      await this.notifications.notify(userId, {
        type: 'grade_decision',
        title: `Your resource grade is now ${g.name}`,
        link: '/resources',
      });
    }

    return { ok: true };
  }
}
