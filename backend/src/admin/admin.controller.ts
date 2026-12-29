import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import type { Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import { Between, ILike, In, Repository } from 'typeorm';
import { AuthUser, CurrentUser, invalidateUserCache, Roles } from '../common/auth';
import { config } from '../config';
import { ComputeService } from '../compute/compute.service';
import { sandboxMode } from '../compute/sandbox';
import { AuditService, NotificationsService, sanitizeGrades, SettingsService } from '../core/core.services';
import {
  AuditLog,
  ComputeNode,
  ForumPost,
  Job,
  Notification,
  Project,
  ProjectActivity,
  ProjectInvitation,
  ResourceQuota,
  User,
  Workspace,
} from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { RegistryService } from '../registry/registry.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { publicUser } from '../users/users.controller';
import { mapLimit, pageParams } from '../common/util';
import { interpreters } from '../compute/pythons';

@Controller('admin')
@Roles('admin')
export class AdminController {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(ResourceQuota) private quotas: Repository<ResourceQuota>,
    @InjectRepository(AuditLog) private auditLogs: Repository<AuditLog>,
    @InjectRepository(Job) private jobs: Repository<Job>,
    @InjectRepository(Workspace) private workspaces: Repository<Workspace>,
    @InjectRepository(Project) private projectsRepo: Repository<Project>,
    @InjectRepository(ComputeNode) private nodes: Repository<ComputeNode>,
    @InjectRepository(ForumPost) private posts: Repository<ForumPost>,
    private settings: SettingsService,
    private audit: AuditService,
    private notify: NotificationsService,
    private compute: ComputeService,
    private projects: ProjectsService,
    private registry: RegistryService,
    private ws: WorkspacesService,
  ) {}

  /* --------------------------------------------------------------- users */

  @Get('users')
  async listUsers(@Query('q') q = '') {
    const where = q
      ? [{ username: ILike(`%${q}%`) }, { email: ILike(`%${q}%`) }, { displayName: ILike(`%${q}%`) }]
      : {};
    const rows = await this.users.find({ where, order: { createdAt: 'DESC' }, take: 500 });
    const quotas = await this.quotas.find({ where: { userId: In(rows.map((user) => user.id)) } });

    return rows.map((user) => ({
      ...publicUser(user),
      email: user.email,
      status: user.status,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
      quota: quotas.find((quota) => quota.userId === user.id) || null,
    }));
  }

  @Post('users')
  async createUser(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const username = String(body.username || '').trim();
    const email = String(body.email || '')
      .trim()
      .toLowerCase();

    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username) || !email.includes('@'))
      throw new BadRequestException('Invalid username or email');

    if (String(body.password || '').length < 8) throw new BadRequestException('Password must be at least 8 characters');

    if (await this.users.findOne({ where: [{ username }, { email }] })) throw new ConflictException('User exists');

    const user = await this.users.save(
      this.users.create({
        username,
        email,
        displayName: body.displayName || username,
        passwordHash: await bcrypt.hash(body.password, 10),
        role: ['admin', 'user', 'guest'].includes(body.role) ? body.role : 'user',
      }),
    );

    this.audit.record(currentUser, 'admin.user_create', username);

    return publicUser(user);
  }

  @Put('users/:id')
  async updateUser(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const user = await this.users.findOne({ where: { id } });
    const patch: Partial<User> = {};

    if (!user) throw new NotFoundException();

    if (body.role && ['admin', 'user', 'guest'].includes(body.role)) {
      if (user.id === currentUser.id && body.role !== 'admin')
        throw new BadRequestException('You cannot remove your own admin role');

      patch.role = body.role;
    }

    if (body.status && ['active', 'suspended'].includes(body.status)) {
      if (user.id === currentUser.id) throw new BadRequestException('You cannot suspend yourself');

      patch.status = body.status;
    }

    if (body.password) {
      if (String(body.password).length < 8) throw new BadRequestException('Password must be at least 8 characters');

      patch.passwordHash = await bcrypt.hash(body.password, 10);
    }

    if (body.displayName !== undefined) patch.displayName = String(body.displayName).slice(0, 128);

    if (body.email) patch.email = String(body.email).toLowerCase();

    await this.users.update(id, patch);
    invalidateUserCache(id);

    if (patch.status === 'suspended') {
      for (const workspace of await this.workspaces.find({
        where: { userId: id, status: In(['starting', 'running']) },
      })) {
        await this.ws.stop(currentUser, workspace.id, 'account suspended').catch(() => undefined);
      }
    }

    const { passwordHash, ...logged } = patch;

    this.audit.record(currentUser, 'admin.user_update', user.username, { ...logged, passwordReset: !!passwordHash });

    return { ok: true };
  }

  @Put('users/:id/quota')
  async setQuota(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    if (body === null || body.reset) {
      await this.quotas.delete({ userId: id });
    } else {
      const num = (v: any, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
      const user = await this.users.findOne({ where: { id } });

      if (!user) throw new NotFoundException();

      const def = await this.settings.grade(user.grade);
      const gpus =
        Number.isFinite(Number(body.gpus)) && Number(body.gpus) >= 0 ? Math.round(Number(body.gpus)) : def.gpus;

      await this.quotas.save({
        userId: id,
        cpu: num(body.cpu, def.cpu),
        memoryMb: num(body.memoryMb, def.memoryMb),
        storageMb: num(body.storageMb, def.storageMb),
        gpus,
        maxConcurrentJobs: num(body.maxConcurrentJobs, def.maxConcurrentJobs),
        maxWorkspaces: num(body.maxWorkspaces, def.maxWorkspaces),
        workspaceTimeLimitMin: num(body.workspaceTimeLimitMin, def.workspaceTimeLimitMin),
        jobTimeLimitMin: num(body.jobTimeLimitMin, def.jobTimeLimitMin),
      });
    }

    this.audit.record(currentUser, 'admin.quota', id, body || {});

    return this.settings.quotaFor(id);
  }

  @Get('users/:id/usage')
  async usage(@Param('id') id: string) {
    const [storage, quota, activeJobs, workspaces] = await Promise.all([
      this.projects.userStorageBytes(id),
      this.settings.quotaFor(id),
      this.jobs.count({ where: { userId: id, status: In(['queued', 'running']) } }),
      this.workspaces.count({ where: { userId: id, status: In(['starting', 'running']) } }),
    ]);

    return { storageBytes: storage, quota, activeJobs, workspaces };
  }

  /* ------------------------------------------------------------ settings */

  @Get('settings')
  async getSettings() {
    // sandbox: how user code is isolated on this server (read-only, not a setting)
    return { ...(await this.settings.all()), sandbox: sandboxMode() };
  }

  @Put('settings')
  async saveSettings(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    if (body.language && !['en', 'ru'].includes(body.language))
      throw new BadRequestException('Language must be en or ru');

    if (body.grades !== undefined) body.grades = sanitizeGrades(body.grades);

    delete body.sandbox;

    const out = await this.settings.set(body);

    this.audit.record(currentUser, 'admin.settings', '', body);

    return { ...out, sandbox: sandboxMode() };
  }

  @Post('announce')
  async announce(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const title = String(body.title || '').trim();

    if (!title) throw new BadRequestException('Title is required');

    await this.notify.broadcast({
      type: 'announcement',
      title,
      body: String(body.body || ''),
      link: body.link || null,
    });
    this.audit.record(currentUser, 'admin.announce', title);

    return { ok: true };
  }

  /* ---------------------------------------------------------- monitoring */

  @Get('monitoring')
  async monitoring() {
    let disk: any = null;

    try {
      const s: any = (fs as any).statfsSync(config.dataDir);

      disk = { totalBytes: s.blocks * s.bsize, freeBytes: s.bavail * s.bsize };
    } catch {}

    const [users, projects, activeJobs, runningWs, posts, jobsByStatus] = await Promise.all([
      this.users.count(),
      this.projectsRepo.count(),
      this.jobs.count({ where: { status: In(['queued', 'running']) } }),
      this.workspaces.count({ where: { status: In(['starting', 'running']) } }),
      this.posts.count({ where: { deleted: false } }),
      this.jobs
        .createQueryBuilder('j')
        .select('j.status', 'status')
        .addSelect('COUNT(*)', 'count')
        .groupBy('j.status')
        .getRawMany()
        .then((rows) => rows.map((row) => ({ status: row.status, count: Number(row.count) }))),
    ]);
    let nodes: any[] = [];
    let nodeError = '';

    try {
      nodes = await this.compute.provider.nodes();

      for (const n of nodes)
        await this.nodes.save({
          name: n.name,
          cpus: n.cpus,
          memoryMb: n.memoryMb,
          state: n.state,
          partitions: n.partitions,
        });
    } catch (error) {
      nodeError = error.message;
      nodes = await this.nodes.find();
    }

    return {
      provider: this.compute.provider.name,
      host: {
        hostname: os.hostname(),
        platform: `${os.type()} ${os.release()}`,
        uptimeSec: os.uptime(),
        load: os.loadavg(),
        cpus: os.cpus().length,
        memTotal: os.totalmem(),
        memFree: os.freemem(),
        node: process.version,
      },
      disk,
      counts: { users, projects, activeJobs, runningWorkspaces: runningWs, forumPosts: posts },
      jobsByStatus,
      nodes,
      nodeError,
      registry: await this.registry.status(),
      pythons: interpreters(),
    };
  }

  @Get('workspaces')
  async allWorkspaces() {
    const rows = await this.workspaces.find({
      where: { status: In(['starting', 'running']) },
      relations: ['project'],
      order: { startedAt: 'DESC' },
    });
    const users = await this.users.find({
      where: { id: In(rows.map((workspace) => workspace.userId).concat(['00000000-0000-0000-0000-000000000000'])) },
    });

    return rows.map((workspace) => ({
      ...this.ws.serialize(workspace),
      project: { id: workspace.project.id, name: workspace.project.name },
      user: users.find((user) => user.id === workspace.userId)?.username,
    }));
  }

  @Get('storage')
  async storage() {
    const users = await this.users.find({ select: ['id', 'username'] });

    const rows = await mapLimit(users, 4, async (user) => {
      const [quota, usedBytes] = await Promise.all([
        this.settings.quotaFor(user.id),
        this.projects.userStorageBytes(user.id),
      ]);

      return { username: user.username, id: user.id, usedBytes, quotaMb: quota.storageMb };
    });

    return rows.sort((a, b) => b.usedBytes - a.usedBytes);
  }

  /* --------------------------------------------------------------- audit */

  private auditWhere(q: any) {
    const where: any = {};

    if (q.action) where.action = ILike(`%${q.action}%`);

    if (q.username) where.username = q.username;

    if (q.from || q.to) where.createdAt = Between(new Date(q.from || 0), new Date(q.to || Date.now() + 86400_000));

    return where;
  }

  @Get('audit')
  async auditLog(@Query() q: any) {
    const take = 100;
    const [items, total] = await this.auditLogs.findAndCount({
      where: this.auditWhere(q),
      order: { createdAt: 'DESC' },
      take,
      skip: (Math.max(1, Number(q.page) || 1) - 1) * take,
    });

    return { items, total, pageSize: take };
  }

  @Get('audit.csv')
  async auditCsv(@Query() q: any, @Res() res: Response) {
    const rows = await this.auditLogs.find({ where: this.auditWhere(q), order: { createdAt: 'DESC' }, take: 50_000 });
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audit.csv"');
    res.write('time,user,action,target,ip,meta\n');

    for (const r of rows)
      res.write(
        [r.createdAt.toISOString(), r.username, r.action, r.target, r.ip, JSON.stringify(r.meta)].map(esc).join(',') +
          '\n',
      );

    res.end();
  }
}

/** Data for the user dashboard in one request */
@Controller('dashboard')
export class DashboardController {
  constructor(
    @InjectRepository(Project) private projectsRepo: Repository<Project>,
    @InjectRepository(Job) private jobs: Repository<Job>,
    @InjectRepository(Notification) private notifications: Repository<Notification>,
    @InjectRepository(ProjectInvitation) private invitations: Repository<ProjectInvitation>,
    @InjectRepository(ProjectActivity) private activity: Repository<ProjectActivity>,
    @InjectRepository(ForumPost) private posts: Repository<ForumPost>,
    private projects: ProjectsService,
    private settings: SettingsService,
    private ws: WorkspacesService,
  ) {}

  @Get()
  async get(@CurrentUser() currentUser: AuthUser) {
    const memberships = await this.projects.members.find({ where: { userId: currentUser.id } });
    const ids = memberships.map((member) => member.projectId);
    const [recentProjects, jobs, unread, invitations, posts, quota, storage, workspaces] = await Promise.all([
      ids.length
        ? this.projectsRepo.find({ where: { id: In(ids), archived: false }, order: { updatedAt: 'DESC' }, take: 6 })
        : [],
      this.jobs.find({
        where: { userId: currentUser.id },
        relations: ['project'],
        order: { createdAt: 'DESC' },
        take: 8,
      }),
      this.notifications.find({
        where: { userId: currentUser.id, read: false },
        order: { createdAt: 'DESC' },
        take: 8,
      }),
      this.invitations.count({ where: { invitedUserId: currentUser.id, status: 'pending' } }),
      this.posts.find({ where: { deleted: false }, relations: ['author'], order: { lastActivityAt: 'DESC' }, take: 6 }),
      this.settings.quotaFor(currentUser.id),
      this.projects.userStorageBytes(currentUser.id),
      this.ws.listForUser(currentUser.id),
    ]);

    return {
      recentProjects,
      workspaces,
      invitations,
      jobs: jobs.map((job) => ({ ...job, project: { id: job.project.id, name: job.project.name } })),
      notifications: unread,
      forum: posts.map((post) => ({
        id: post.id,
        title: post.title,
        replyCount: post.replyCount,
        score: post.score,
        author: publicUser(post.author),
        lastActivityAt: post.lastActivityAt,
      })),
      usage: {
        storageBytes: storage,
        quota,
        activeJobs: jobs.filter((job) => ['queued', 'running'].includes(job.status)).length,
      },
    };
  }

  /** Activity in the user's projects, one page at a time, newest first */
  @Get('activity')
  async activityPage(
    @CurrentUser() currentUser: AuthUser,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const p = pageParams(page, pageSize, 10, 50);
    const ids = (await this.projects.members.find({ where: { userId: currentUser.id } })).map(
      (member) => member.projectId,
    );

    if (!ids.length) return { items: [], total: 0, page: p.page, pageSize: p.take };

    const [rows, total] = await this.activity.findAndCount({
      where: { projectId: In(ids) },
      relations: ['user'],
      order: { createdAt: 'DESC' },
      skip: p.skip,
      take: p.take,
    });
    const names = new Map(
      (
        await this.projectsRepo.find({
          where: { id: In([...new Set(rows.map((row) => row.projectId))]) },
          select: ['id', 'name'],
        })
      ).map((project) => [project.id, project.name]),
    );

    return {
      items: rows.map((row) => ({
        ...row,
        user: row.user ? publicUser(row.user) : null,
        projectName: names.get(row.projectId),
      })),
      total,
      page: p.page,
      pageSize: p.take,
    };
  }
}
