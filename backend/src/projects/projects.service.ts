import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import { AuthUser } from '../common/auth';
import { EventBus } from '../common/events';
import { TtlCache } from '../common/ttl-cache';
import { dirSizeBytes, mapLimit } from '../common/util';
import { config } from '../config';
import { AuditService, SettingsService } from '../core/core.services';
import { Project, ProjectActivity, ProjectMember, ProjectRole, User } from '../entities';
import { GitService } from '../git/git.service';

const RANK: Record<ProjectRole, number> = { guest: 1, viewer: 2, editor: 3, admin: 4, owner: 5 };

/** How long a user's storage total is reused before the project folders are scanned again */
const STORAGE_CACHE_MS = 30_000;
const MB = 1024 * 1024;

export interface ProjectAccess {
  project: Project;
  role: ProjectRole | null;
  canExecute: boolean;
  member: ProjectMember | null;
}

@Injectable()
export class ProjectsService {
  private log = new Logger('Projects');

  /** Per-user storage totals, shared by quota checks, the dashboard and the Resources page */
  private storageCache = new TtlCache<Promise<number>>(STORAGE_CACHE_MS, 50_000);

  constructor(
    @InjectRepository(Project) public projects: Repository<Project>,
    @InjectRepository(ProjectMember) public members: Repository<ProjectMember>,
    @InjectRepository(ProjectActivity) private activity: Repository<ProjectActivity>,
    @InjectRepository(User) private users: Repository<User>,
    private git: GitService,
    private settings: SettingsService,
    private audit: AuditService,
    private bus: EventBus,
  ) {}

  dir(projectId: string) {
    return path.join(config.projectsDir, projectId);
  }

  /** Resolve the caller's effective role. Public projects grant 'viewer' to everyone. */
  async access(user: AuthUser | null | undefined, projectId: string): Promise<ProjectAccess> {
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw new NotFoundException('Project not found');

    const project = await this.projects.findOne({ where: { id: projectId }, relations: ['owner'] });

    if (!project) throw new NotFoundException('Project not found');

    let member: ProjectMember | null = null;
    let role: ProjectRole | null = null;

    if (user) {
      member = await this.members.findOne({ where: { projectId, userId: user.id } });
      role = member?.role ?? null;

      if (user.role === 'admin' && (!role || RANK[role] < RANK.admin)) role = 'admin';
    }

    if (!role && project.visibility === 'public') {
      if (user || (await this.settings.get('guestAccess'))) role = 'viewer';
    }

    const canExecute = !!user && !!role && RANK[role] >= RANK.editor && (member ? member.canExecute : true);

    return { project, role, canExecute, member };
  }

  async require(user: AuthUser | null | undefined, projectId: string, min: ProjectRole): Promise<ProjectAccess> {
    const a = await this.access(user, projectId);

    if (!a.role) throw new NotFoundException('Project not found');

    if (RANK[a.role] < RANK[min]) throw new ForbiddenException(`Requires ${min} access`);

    if (a.project.archived && RANK[min] >= RANK.editor && min !== 'admin' && min !== 'owner') {
      throw new ForbiddenException('Project is archived (read-only)');
    }

    return a;
  }

  async requireExecute(user: AuthUser, projectId: string) {
    const access = await this.require(user, projectId, 'editor');

    if (!access.canExecute) throw new ForbiddenException('You are not allowed to execute code in this project');

    return access;
  }

  record(projectId: string, user: AuthUser | null, type: string, message: string, meta: Record<string, any> = {}) {
    this.activity
      .insert({ projectId, userId: user?.id ?? null, type, message, meta })
      .then(() => this.bus.emit('topic', { topic: 'project:' + projectId, event: 'activity', data: { type, message } }))
      .catch((e) => this.log.warn(e.message));
    this.projects.update(projectId, { updatedAt: new Date() }).catch(() => undefined);
  }

  /** One page of a project's activity, newest first */
  async listActivity(projectId: string, skip: number, take: number) {
    return this.activity.findAndCount({
      where: { projectId },
      relations: ['user'],
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
  }

  /** Everyone who has activity in the project, most recently active first */
  async activityContributors(projectId: string, limit = 50): Promise<User[]> {
    const rows: { userId: string }[] = await this.activity
      .createQueryBuilder('a')
      .select('a.userId', 'userId')
      .addSelect('MAX(a.createdAt)', 'last')
      .where('a.projectId = :projectId AND a.userId IS NOT NULL', { projectId })
      .groupBy('a.userId')
      .orderBy('last', 'DESC')
      .limit(limit)
      .getRawMany();

    if (!rows.length) return [];

    const users = await this.users.find({ where: { id: In(rows.map((row) => row.userId)) } });
    const byId = new Map(users.map((user) => [user.id, user]));

    return rows.map((row) => byId.get(row.userId)).filter((user): user is User => !!user);
  }

  async author(user: AuthUser) {
    const u = await this.users.findOne({ where: { id: user.id } });

    return { name: u?.displayName || user.username, email: u?.email || `${user.username}@labx.local` };
  }

  async create(
    user: AuthUser,
    body: { name: string; description?: string; visibility?: string; template?: string; tags?: string[] },
  ) {
    const name = String(body.name || '').trim();

    if (!name || name.length > 128) throw new BadRequestException('Project name is required (max 128 chars)');

    const project = await this.projects.save(
      this.projects.create({
        name,
        description: String(body.description || '').slice(0, 5000),
        ownerId: user.id,
        visibility: body.visibility === 'public' ? 'public' : 'private',
        tags: Array.isArray(body.tags) ? body.tags.map(String).slice(0, 10) : [],
      }),
    );

    await this.members.save(
      this.members.create({ projectId: project.id, userId: user.id, role: 'owner', canExecute: true }),
    );

    const dir = this.dir(project.id);

    fs.mkdirSync(dir, { recursive: true });
    this.writeTemplate(dir, name, body.template || 'basic');

    try {
      await this.git.init(dir, 'main');
      await this.git.commitAll(dir, 'Initial commit', await this.author(user));
    } catch (error) {
      this.log.warn('git init failed: ' + error.message);
    }

    this.record(project.id, user, 'project.created', `created project ${name}`);
    this.audit.record(user, 'project.create', project.id, { name });

    return project;
  }

  private writeTemplate(dir: string, name: string, template: string) {
    const w = (f: string, c: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), c);
    };

    w('README.md', `# ${name}\n\nCreated with LabX.\n`);
    w('.gitignore', '.venv/\n__pycache__/\n*.pyc\n.ipynb_checkpoints/\n.labx/\n');

    if (template === 'empty') return;

    w('main.py', 'def main():\n    print("Hello from LabX!")\n\n\nif __name__ == "__main__":\n    main()\n');
    w('requirements.txt', '# Add one package per line, e.g.\n# numpy\n');

    if (template === 'datascience' || template === 'notebook') {
      w('requirements.txt', 'numpy\npandas\nmatplotlib\n');
      w(
        'analysis.ipynb',
        JSON.stringify(
          {
            cells: [
              { cell_type: 'markdown', metadata: {}, source: [`# ${name}\n`, 'Exploratory analysis notebook.'] },
              {
                cell_type: 'code',
                metadata: {},
                execution_count: null,
                outputs: [],
                source: [
                  'import numpy as np\n',
                  'import matplotlib.pyplot as plt\n',
                  '\n',
                  'x = np.linspace(0, 10, 200)\n',
                  'plt.plot(x, np.sin(x))\n',
                  'plt.title("sin(x)")\n',
                  'plt.show()',
                ],
              },
            ],
            metadata: {
              kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
              language_info: { name: 'python' },
            },
            nbformat: 4,
            nbformat_minor: 5,
          },
          null,
          1,
        ),
      );
    }

    if (template === 'simulation') {
      w(
        'simulate.py',
        [
          'import argparse, math, random, time',
          '',
          '',
          'def run(steps: int, seed: int):',
          '    random.seed(seed)',
          '    x = 0.0',
          '    for i in range(steps):',
          '        x += random.gauss(0, 1)',
          '        if i % max(1, steps // 10) == 0:',
          '            print(f"step={i} x={x:.4f}", flush=True)',
          '            time.sleep(0.2)',
          '    print(f"final x={x:.4f}")',
          '    with open("result.txt", "w") as f:',
          '        f.write(f"{x}\\n")',
          '',
          '',
          'if __name__ == "__main__":',
          '    p = argparse.ArgumentParser()',
          '    p.add_argument("--steps", type=int, default=1000)',
          '    p.add_argument("--seed", type=int, default=0)',
          '    a = p.parse_args()',
          '    run(a.steps, a.seed)',
          '',
        ].join('\n'),
      );
    }
  }

  async fork(user: AuthUser, sourceId: string, name?: string) {
    const src = await this.require(user, sourceId, 'viewer');

    if (src.project.visibility !== 'public' && !src.member && user.role !== 'admin') {
      throw new ForbiddenException('Only public or shared projects can be forked');
    }

    const project = await this.projects.save(
      this.projects.create({
        name: (name || src.project.name).slice(0, 128),
        description: src.project.description,
        ownerId: user.id,
        visibility: 'private',
        forkedFromId: src.project.id,
        tags: src.project.tags,
        defaultBranch: src.project.defaultBranch,
        stripNotebookOutputs: src.project.stripNotebookOutputs,
        pythonVersion: src.project.pythonVersion,
      }),
    );

    await this.members.save(this.members.create({ projectId: project.id, userId: user.id, role: 'owner' }));

    const srcDir = this.dir(sourceId);
    const dir = this.dir(project.id);

    if (await this.git.isRepo(srcDir).catch(() => false)) {
      await this.git.clone(srcDir, dir, true);
      await this.git.run(dir, ['remote', 'rename', 'origin', 'upstream'], { allowFail: true });
    } else {
      fs.cpSync(srcDir, dir, { recursive: true, filter: (p) => !p.includes(`${path.sep}.venv`) });
    }

    await this.projects.increment({ id: sourceId }, 'forkCount', 1);
    this.record(project.id, user, 'project.forked', `forked from ${src.project.name}`, { from: sourceId });
    this.record(sourceId, user, 'project.fork', `${user.username} forked this project`, { to: project.id });
    this.audit.record(user, 'project.fork', project.id, { from: sourceId });

    return project;
  }

  async remove(user: AuthUser, projectId: string) {
    const access = await this.require(user, projectId, 'owner');

    await this.projects.delete(access.project.id);

    // Deleting a large project tree must not block other requests
    await fs.promises.rm(this.dir(projectId), { recursive: true, force: true });
    this.storageCache.delete(access.project.ownerId);

    this.audit.record(user, 'project.delete', projectId, { name: access.project.name });
  }

  /**
   * Bytes used by all projects owned by a user (excluding .git / .venv), cached for STORAGE_CACHE_MS.
   * Concurrent callers share one scan; `fresh` forces a new one.
   */
  userStorageBytes(userId: string, fresh = false): Promise<number> {
    if (fresh) this.storageCache.delete(userId);

    return this.storageCache.getOrSet(userId, async () => {
      const owned = await this.projects.find({ where: { ownerId: userId }, select: ['id'] });
      const sizes = await mapLimit(owned, 4, (project) => dirSizeBytes(this.dir(project.id)));

      return sizes.reduce((sum, size) => sum + size, 0);
    });
  }

  /** Refuses a write of `extraBytes` that would take the owner over their storage quota */
  async checkQuota(projectOwnerId: string, extraBytes: number) {
    const [quota, used] = await Promise.all([
      this.settings.quotaFor(projectOwnerId),
      this.userStorageBytes(projectOwnerId),
    ]);
    const limit = quota.storageMb * MB;

    if (used + extraBytes > limit) throw new ForbiddenException(`Storage quota exceeded (${quota.storageMb} MB)`);

    // Count the write in the cached total, so a burst of uploads cannot pass the check on the same stale number
    if (extraBytes) this.storageCache.update(projectOwnerId, (total) => total.then((bytes) => bytes + extraBytes));
  }
}

export { RANK };
