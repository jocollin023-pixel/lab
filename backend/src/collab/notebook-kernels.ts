import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuthUser, CurrentUser } from '../common/auth';
import { EventBus } from '../common/events';
import { safeJoin } from '../common/util';
import { User, Workspace } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { CollabGateway } from './collab.gateway';

export interface SharedKernel {
  workspaceId: string;
  sessionId: string;
  kernelId: string;
  kernelName: string;
  hostId: string;
  hostName: string;
}

/**
 * One kernel per notebook, shared by everyone working on it.
 * The kernel lives in the kernel server (workspace) of whoever started it first; collaborators with execute
 * permission connect to it through the authenticated proxy, so variables and execution counts are shared.
 * Kernel changes (started, switched, stopped, host server gone) are announced to everyone with the notebook open.
 */
@Injectable()
export class NotebookKernelsService {
  private log = new Logger('NotebookKernels');
  private registry = new Map<string, SharedKernel>();
  private locks = new Map<string, Promise<unknown>>();

  constructor(
    @InjectRepository(Workspace) private wsRepo: Repository<Workspace>,
    @InjectRepository(User) private users: Repository<User>,
    private workspaces: WorkspacesService,
    private projects: ProjectsService,
    private collab: CollabGateway,
    bus: EventBus,
  ) {
    bus.on('topic', ({ event, data }: any) => {
      if (event === 'workspace' && (data?.type === 'stopped' || data?.type === 'error'))
        this.dropWorkspace(String(data.id));
    });
  }

  private key(projectId: string, rel: string) {
    return `${projectId}:${rel}`;
  }

  normalize(projectId: string, path: string) {
    const rel = String(path || '')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');

    safeJoin(this.projects.dir(projectId), rel); // rejects traversal

    if (!rel.endsWith('.ipynb')) throw new NotFoundException('Not a notebook');

    return rel;
  }

  /** Call the Jupyter REST API of a workspace (the platform holds its token) */
  private async jupyter<T = any>(wsId: string, p: string, init: RequestInit = {}): Promise<T> {
    const t = await this.workspaces.proxyTarget(wsId);

    if (!t) throw new ServiceUnavailableException('The kernel server is not running');

    const r = await fetch(`${t.target}/jupyter/${wsId}${p}`, {
      ...init,
      headers: { Authorization: `token ${t.token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    });

    if (!r.ok)
      throw new ServiceUnavailableException(
        `Kernel server: ${r.status} ${await r.text().catch(() => '')}`.slice(0, 300),
      );

    return (r.status === 204 ? null : await r.json()) as T;
  }

  private async describe(workspace: Workspace, s: any): Promise<SharedKernel> {
    const host = await this.users.findOne({ where: { id: workspace.userId } });

    return {
      workspaceId: workspace.id,
      sessionId: s.id,
      kernelId: s.kernel.id,
      kernelName: s.kernel.name,
      hostId: workspace.userId,
      hostName: host?.username || '?',
    };
  }

  /** The kernel collaborators already use for this notebook, if any */
  async find(projectId: string, rel: string): Promise<SharedKernel | null> {
    const key = this.key(projectId, rel);
    const cached = this.registry.get(key);

    if (cached) {
      try {
        const sessions = await this.jupyter<any[]>(cached.workspaceId, '/api/sessions');
        const s = sessions.find((session) => session.id === cached.sessionId);

        if (s) {
          cached.kernelId = s.kernel.id;
          cached.kernelName = s.kernel.name;

          return cached;
        }
      } catch {}

      this.registry.delete(key);
    }

    // a kernel may have been started elsewhere (the Notebooks tab, an older client, after a backend restart)
    const running = await this.wsRepo.find({
      where: { projectId, status: In(['running']) },
      order: { startedAt: 'ASC' },
    });

    for (const workspace of running) {
      try {
        const sessions = await this.jupyter<any[]>(workspace.id, '/api/sessions');
        const s = sessions.find((session) => session.path === rel);

        if (s) {
          const info = await this.describe(workspace, s);

          this.registry.set(key, info);

          return info;
        }
      } catch {}
    }

    return null;
  }

  private async locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) || Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);

    this.locks.set(key, run);

    try {
      return await run;
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key);
    }
  }

  /** Join the notebook's kernel, or start it in the caller's kernel server */
  async start(
    user: AuthUser,
    projectId: string,
    rel: string,
    workspaceId: string,
    kernelName?: string,
  ): Promise<SharedKernel> {
    return this.locked(this.key(projectId, rel), async () => {
      const existing = await this.find(projectId, rel);

      if (existing) return existing;

      const workspace = await this.wsRepo.findOne({ where: { id: workspaceId } });

      if (
        !workspace ||
        workspace.projectId !== projectId ||
        workspace.status !== 'running' ||
        !(await this.workspaces.canUse(user.id, workspace.id))
      ) {
        throw new ServiceUnavailableException('Your kernel server is not running');
      }

      // the notebook's kernelspec if this server has it, else the server's default. A notebook asking for the
      // generic "python3" gets the project's own environment (its Python version) when it has been set up.
      const specs = await this.jupyter(workspace.id, '/api/kernelspecs').catch(() => null);
      const has = (k?: string) => !!k && !!specs?.kernelspecs?.[k];
      const project = has('labx-project') ? 'labx-project' : '';
      const name =
        has(kernelName) && !(kernelName === 'python3' && project)
          ? kernelName!
          : project || specs?.default || 'python3';
      const s = await this.jupyter(workspace.id, '/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ path: rel, name: rel.split('/').pop(), type: 'notebook', kernel: { name } }),
      });
      const info = await this.describe(workspace, s);

      this.registry.set(this.key(projectId, rel), info);
      this.collab.notify(projectId, rel, 'kernel', { kernel: info });
      this.log.log(`${user.username} started the shared kernel of ${rel} on ${info.hostName}'s server`);

      return info;
    });
  }

  async change(projectId: string, rel: string, kernelName: string): Promise<SharedKernel> {
    return this.locked(this.key(projectId, rel), async () => {
      const cur = await this.find(projectId, rel);

      if (!cur) throw new NotFoundException('No kernel is running for this notebook');

      const s = await this.jupyter(cur.workspaceId, '/api/sessions/' + cur.sessionId, {
        method: 'PATCH',
        body: JSON.stringify({ kernel: { name: kernelName } }),
      });
      const info = { ...cur, kernelId: s.kernel.id, kernelName: s.kernel.name };

      this.registry.set(this.key(projectId, rel), info);
      this.collab.notify(projectId, rel, 'kernel', { kernel: info });

      return info;
    });
  }

  async stop(projectId: string, rel: string) {
    return this.locked(this.key(projectId, rel), async () => {
      const cur = await this.find(projectId, rel);

      if (cur)
        await this.jupyter(cur.workspaceId, '/api/sessions/' + cur.sessionId, { method: 'DELETE' }).catch(
          () => undefined,
        );

      this.registry.delete(this.key(projectId, rel));
      this.collab.notify(projectId, rel, 'kernel', { kernel: null });

      return { ok: true };
    });
  }

  /** A kernel server stopped: its notebooks no longer have a kernel */
  private dropWorkspace(wsId: string) {
    for (const [key, info] of [...this.registry]) {
      if (info.workspaceId !== wsId) continue;

      this.registry.delete(key);

      const i = key.indexOf(':');

      this.collab.notify(key.slice(0, i), key.slice(i + 1), 'kernel', { kernel: null });
    }
  }
}

@Controller('projects/:id/notebook-kernel')
export class NotebookKernelsController {
  constructor(
    private svc: NotebookKernelsService,
    private projects: ProjectsService,
  ) {}

  @Get()
  async get(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Query('path') path: string) {
    await this.projects.requireExecute(currentUser, id);

    return { kernel: await this.svc.find(id, this.svc.normalize(id, path)) };
  }

  @Post()
  async start(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.projects.requireExecute(currentUser, id);

    return {
      kernel: await this.svc.start(
        currentUser,
        id,
        this.svc.normalize(id, body.path),
        String(body.workspaceId || ''),
        body.kernelName,
      ),
    };
  }

  @Put()
  async change(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.projects.requireExecute(currentUser, id);

    return {
      kernel: await this.svc.change(id, this.svc.normalize(id, body.path), String(body.kernelName || 'python3')),
    };
  }

  @Delete()
  @HttpCode(200)
  async stop(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Query('path') path: string) {
    await this.projects.requireExecute(currentUser, id);

    return this.svc.stop(id, this.svc.normalize(id, path));
  }
}
