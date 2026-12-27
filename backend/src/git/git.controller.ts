import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import { Repository } from 'typeorm';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { NotificationsService } from '../core/core.services';
import { Project, ProjectMember, PullRequest, PullRequestComment } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { publicUser } from '../users/users.controller';
import { assertBranch, GitService } from './git.service';

@Controller('projects/:id/git')
export class GitController {
  constructor(
    private svc: ProjectsService,
    private git: GitService,
    private notify: NotificationsService,
    @InjectRepository(PullRequest) private prs: Repository<PullRequest>,
    @InjectRepository(PullRequestComment) private prComments: Repository<PullRequestComment>,
  ) {}

  /**
   * A remote that is a directory on this server must be a project the user may read (pull) or write (push);
   * git then sees just that directory. Network remotes (http, ssh) need nothing.
   */
  private async localRemote(
    currentUser: AuthUser,
    repoDir: string,
    remote: string,
    need: 'viewer' | 'editor',
  ): Promise<string[]> {
    const url = await this.git.remoteUrl(repoDir, remote);

    if (!url || /^(https?|ssh|git):\/\//i.test(url) || /^[\w.-]+@[\w.-]+:/.test(url)) return [];

    const local = url.replace(/^file:\/\//i, '');
    const root = path.resolve(path.dirname(this.svc.dir('x')));
    const target = path.resolve(repoDir, local);
    const rel = path.relative(root, target);
    const id = rel.split(path.sep)[0];

    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/^[0-9a-f-]{36}$/i.test(id)) {
      throw new BadRequestException('This remote points to a directory on the server that is not a project');
    }

    await this.svc.require(currentUser, id, need);

    return [path.join(root, id)];
  }

  private dir(id: string) {
    return this.svc.dir(id);
  }

  private async repoDir(id: string) {
    const d = this.dir(id);

    if (!(await this.git.isRepo(d))) throw new BadRequestException('NOT_A_REPO');

    return d;
  }

  @Public()
  @Get('status')
  async status(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string) {
    await this.svc.require(currentUser, id, 'viewer');

    const d = this.dir(id);

    if (!(await this.git.isRepo(d))) return { initialized: false };

    return { initialized: true, ...(await this.git.status(d)) };
  }

  @Post('init')
  async init(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const access = await this.svc.require(currentUser, id, 'admin');
    const d = this.dir(id);

    if (await this.git.isRepo(d)) throw new BadRequestException('Already a Git repository');

    await this.git.init(d, access.project.defaultBranch || 'main');

    if (!fs.existsSync(d + '/.gitignore'))
      fs.writeFileSync(d + '/.gitignore', '.venv/\n__pycache__/\n.ipynb_checkpoints/\n.labx/\n');

    await this.git.commitAll(d, 'Initial commit', await this.svc.author(currentUser)).catch(() => undefined);
    await this.svc.projects.update(id, { gitEnabled: true });
    this.svc.record(id, currentUser, 'git.init', 'initialized Git repository');

    return { ok: true };
  }

  @Post('commit')
  async commit(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const c = await this.git.commitAll(
      await this.repoDir(id),
      String(body.message || ''),
      await this.svc.author(currentUser),
      body.paths,
    );

    this.svc.record(id, currentUser, 'git.commit', `committed "${c?.subject}"`, { hash: c?.hash });

    return c;
  }

  @Public()
  @Get('log')
  async log(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string, @Query() q: any) {
    await this.svc.require(currentUser, id, 'viewer');

    return this.git.log(await this.repoDir(id), {
      path: q.path,
      ref: q.ref,
      skip: Number(q.skip) || 0,
      limit: Math.min(200, Number(q.limit) || 50),
    });
  }

  @Public()
  @Get('commits/:hash')
  async commitDetail(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Param('hash') hash: string,
  ) {
    await this.svc.require(currentUser, id, 'viewer');

    return this.git.show(await this.repoDir(id), hash);
  }

  @Public()
  @Get('diff')
  async diff(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('path') p?: string,
    @Query('base') base?: string,
    @Query('head') head?: string,
  ) {
    await this.svc.require(currentUser, id, 'viewer');

    const d = await this.repoDir(id);

    if (base && head) return { diff: await this.git.diffRefs(d, base, head) };

    return { diff: await this.git.diffWorking(d, p) };
  }

  /** File content at a revision (notebook / file version history) */
  @Public()
  @Get('file')
  async fileAt(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('ref') ref: string,
    @Query('path') p: string,
  ) {
    await this.svc.require(currentUser, id, 'viewer');

    return { content: await this.git.fileAt(await this.repoDir(id), ref, p) };
  }

  @Post('restore')
  async restore(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');
    await this.git.restore(await this.repoDir(id), String(body.ref), String(body.path));
    this.svc.record(id, currentUser, 'git.restore', `restored ${body.path} from ${String(body.ref).slice(0, 8)}`);

    return { ok: true };
  }

  @Post('discard')
  async discard(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');
    await this.git.discard(await this.repoDir(id), String(body.path));

    return { ok: true };
  }

  @Public()
  @Get('branches')
  async branches(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string) {
    await this.svc.require(currentUser, id, 'viewer');

    return this.git.branches(await this.repoDir(id));
  }

  @Post('branches')
  async createBranch(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const d = await this.repoDir(id);

    await this.git.createBranch(d, String(body.name), body.from || undefined);

    if (body.checkout) await this.git.checkout(d, String(body.name));

    this.svc.record(id, currentUser, 'git.branch', `created branch ${body.name}`);

    return { ok: true };
  }

  @Post('checkout')
  async checkout(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');
    await this.git.checkout(await this.repoDir(id), String(body.name));
    this.svc.record(id, currentUser, 'git.checkout', `switched to branch ${body.name}`);

    return { ok: true };
  }

  @Delete('branches/:name')
  async deleteBranch(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Param('name') name: string) {
    const access = await this.svc.require(currentUser, id, 'admin');

    if (name === access.project.defaultBranch) throw new BadRequestException('Cannot delete the default branch');

    await this.git.deleteBranch(await this.repoDir(id), name);
    this.svc.record(id, currentUser, 'git.branch_deleted', `deleted branch ${name}`);

    return { ok: true };
  }

  @Post('merge')
  async merge(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const out = await this.git.merge(await this.repoDir(id), String(body.source), await this.svc.author(currentUser));

    this.svc.record(id, currentUser, 'git.merge', `merged ${body.source}`);

    return { output: out };
  }

  @Get('remotes')
  async remotes(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    await this.svc.require(currentUser, id, 'editor');

    return this.git.remotes(await this.repoDir(id));
  }

  @Post('remotes')
  async setRemote(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'admin');
    await this.git.setRemote(await this.repoDir(id), String(body.name || 'origin'), String(body.url || ''));
    this.svc.record(id, currentUser, 'git.remote', `set remote ${body.name || 'origin'}`);

    return { ok: true };
  }

  @Delete('remotes/:name')
  async removeRemote(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Param('name') name: string) {
    await this.svc.require(currentUser, id, 'admin');
    await this.git.removeRemote(await this.repoDir(id), name);

    return { ok: true };
  }

  @Post('push')
  async push(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const d = await this.repoDir(id);
    const branch = body.branch || (await this.git.currentBranch(d));
    const remote = String(body.remote || 'origin');
    const out = await this.git.push(d, remote, branch, await this.localRemote(currentUser, d, remote, 'editor'));

    this.svc.record(id, currentUser, 'git.push', `pushed ${branch} to ${body.remote || 'origin'}`);

    return { output: out };
  }

  @Post('pull')
  async pull(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const d = await this.repoDir(id);
    const branch = body.branch || (await this.git.currentBranch(d));
    const remote = String(body.remote || 'origin');
    const out = await this.git.pull(
      d,
      remote,
      branch,
      await this.svc.author(currentUser),
      await this.localRemote(currentUser, d, remote, 'viewer'),
    );

    this.svc.record(id, currentUser, 'git.pull', `pulled ${branch} from ${body.remote || 'origin'}`);

    return { output: out };
  }

  /* ------------------------------------------------------- pull requests */

  @Public()
  @Get('pulls')
  async listPulls(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('status') status = 'open',
  ) {
    await this.svc.require(currentUser, id, 'viewer');

    const where: any = { projectId: id };

    if (status !== 'all') where.status = status;

    const rows = await this.prs.find({ where, relations: ['author'], order: { number: 'DESC' } });

    return rows.map((pullRequest) => ({ ...pullRequest, author: publicUser(pullRequest.author) }));
  }

  @Post('pulls')
  async createPull(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const sourceProjectId: string | null = body.sourceProjectId || null;
    const target = await this.svc.require(currentUser, id, sourceProjectId ? 'viewer' : 'editor');
    const d = await this.repoDir(id);
    const sourceBranch = String(body.sourceBranch || '');
    const targetBranch = String(body.targetBranch || target.project.defaultBranch);

    assertBranch(sourceBranch);
    assertBranch(targetBranch);

    if (sourceProjectId) {
      // Pull request from a fork the user can edit
      const src = await this.svc.require(currentUser, sourceProjectId, 'editor');

      if (src.project.forkedFromId !== id)
        throw new BadRequestException('Source project is not a fork of this project');
    } else if (sourceBranch === targetBranch) {
      throw new BadRequestException('Source and target branch must differ');
    }

    const title = String(body.title || '').trim();

    if (!title) throw new BadRequestException('Title is required');

    const last = await this.prs.findOne({ where: { projectId: id }, order: { number: 'DESC' } });
    const pullRequest = await this.prs.save(
      this.prs.create({
        projectId: id,
        number: (last?.number || 0) + 1,
        title: title.slice(0, 200),
        description: String(body.description || ''),
        sourceBranch,
        targetBranch,
        sourceProjectId,
        authorId: currentUser.id,
      }),
    );

    await this.refreshForkRef(d, pullRequest);
    this.svc.record(id, currentUser, 'pr.opened', `opened pull request #${pullRequest.number}: ${pullRequest.title}`);

    const admins = await this.svc.members.find({
      where: [
        { projectId: id, role: 'owner' },
        { projectId: id, role: 'admin' },
      ],
    });

    await this.notify.notifyMany(
      admins.map((member) => member.userId).filter((u) => u !== currentUser.id),
      {
        type: 'pr.opened',
        title: `PR #${pullRequest.number} opened in ${target.project.name}`,
        body: pullRequest.title,
        link: `/projects/${id}?tab=git&pr=${pullRequest.number}`,
      },
    );

    return pullRequest;
  }

  private headRef(pullRequest: PullRequest) {
    return pullRequest.sourceProjectId ? `refs/labx/pr/${pullRequest.number}` : pullRequest.sourceBranch;
  }

  private async refreshForkRef(d: string, pullRequest: PullRequest) {
    if (pullRequest.sourceProjectId && pullRequest.status === 'open') {
      await this.git.fetchFrom(
        d,
        this.svc.dir(pullRequest.sourceProjectId),
        pullRequest.sourceBranch,
        `refs/labx/pr/${pullRequest.number}`,
      );
    }
  }

  @Public()
  @Get('pulls/:num')
  async getPull(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string, @Param('num') num: string) {
    await this.svc.require(currentUser, id, 'viewer');

    const pullRequest = await this.prs.findOne({
      where: { projectId: id, number: Number(num) },
      relations: ['author'],
    });

    if (!pullRequest) throw new NotFoundException();

    const d = await this.repoDir(id);
    let diff = '';
    let commits: any[] = [];
    let error = '';

    try {
      await this.refreshForkRef(d, pullRequest);
      diff = await this.git.diffRefs(d, pullRequest.targetBranch, this.headRef(pullRequest));

      const r = await this.git.run(
        d,
        [
          'log',
          '--pretty=format:%h%x1f%an%x1f%ad%x1f%s',
          '--date=iso-strict',
          `${pullRequest.targetBranch}..${this.headRef(pullRequest)}`,
        ],
        { allowFail: true },
      );

      commits = r.stdout
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [short, author, date, subject] = l.split('\x1f');

          return { short, author, date, subject };
        });
    } catch (e) {
      error = e.message;
    }

    const comments = await this.prComments.find({
      where: { pullRequestId: pullRequest.id },
      relations: ['user'],
      order: { createdAt: 'ASC' },
    });

    return {
      ...pullRequest,
      author: publicUser(pullRequest.author),
      diff,
      commits,
      error,
      comments: comments.map((comment) => ({ ...comment, user: publicUser(comment.user) })),
    };
  }

  @Post('pulls/:num/comments')
  async commentPull(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Param('num') num: string,
    @Body() body: any,
  ) {
    const access = await this.svc.require(currentUser, id, 'viewer');
    const pullRequest = await this.prs.findOne({ where: { projectId: id, number: Number(num) } });

    if (!pullRequest) throw new NotFoundException();

    const kind = ['comment', 'approve', 'request_changes'].includes(body.kind) ? body.kind : 'comment';

    if (kind !== 'comment' && !['owner', 'admin', 'editor'].includes(access.role!))
      throw new ForbiddenException('Only editors can review');

    const text = String(body.body || '').trim();

    if (!text && kind === 'comment') throw new BadRequestException('Comment is empty');

    const c = await this.prComments.save(
      this.prComments.create({
        pullRequestId: pullRequest.id,
        userId: currentUser.id,
        body: text,
        kind,
        path: body.path || null,
        line: body.line ?? null,
      }),
    );

    if (pullRequest.authorId !== currentUser.id) {
      await this.notify.notify(pullRequest.authorId, {
        type: 'pr.review',
        title: `${currentUser.username} ${kind === 'approve' ? 'approved' : kind === 'request_changes' ? 'requested changes on' : 'commented on'} PR #${pullRequest.number}`,
        body: text.slice(0, 200),
        link: `/projects/${id}?tab=git&pr=${pullRequest.number}`,
      });
    }

    await this.notify.notifyMentions(text, currentUser.id, {
      type: 'mention',
      title: `${currentUser.username} mentioned you on PR #${pullRequest.number}`,
      link: `/projects/${id}?tab=git&pr=${pullRequest.number}`,
    });

    return c;
  }

  @Post('pulls/:num/merge')
  @HttpCode(200)
  async mergePull(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Param('num') num: string) {
    await this.svc.require(currentUser, id, 'admin');

    const pullRequest = await this.prs.findOne({ where: { projectId: id, number: Number(num), status: 'open' } });

    if (!pullRequest) throw new NotFoundException('Open pull request not found');

    const d = await this.repoDir(id);
    const status = await this.git.status(d);

    if (status.files.length)
      throw new BadRequestException('The project has uncommitted changes. Commit or discard them first.');

    const original = status.branch;

    await this.refreshForkRef(d, pullRequest);
    await this.git.checkout(d, pullRequest.targetBranch);

    try {
      await this.git.merge(
        d,
        this.headRef(pullRequest),
        await this.svc.author(currentUser),
        `Merge pull request #${pullRequest.number}: ${pullRequest.title}`,
      );
    } finally {
      if (original !== pullRequest.targetBranch && original !== 'HEAD')
        await this.git.checkout(d, original).catch(() => undefined);
    }

    await this.prs.update(pullRequest.id, { status: 'merged', mergedById: currentUser.id });
    this.svc.record(id, currentUser, 'pr.merged', `merged pull request #${pullRequest.number}`);

    if (pullRequest.authorId !== currentUser.id) {
      await this.notify.notify(pullRequest.authorId, {
        type: 'pr.merged',
        title: `PR #${pullRequest.number} was merged`,
        body: pullRequest.title,
        link: `/projects/${id}?tab=git&pr=${pullRequest.number}`,
      });
    }

    return { ok: true };
  }

  @Post('pulls/:num/close')
  @HttpCode(200)
  async closePull(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Param('num') num: string,
    @Body() body: any,
  ) {
    const pullRequest = await this.prs.findOne({ where: { projectId: id, number: Number(num) } });

    if (!pullRequest) throw new NotFoundException();

    if (pullRequest.authorId !== currentUser.id) await this.svc.require(currentUser, id, 'admin');

    const status = body?.reopen ? 'open' : 'closed';

    await this.prs.update(pullRequest.id, { status });
    this.svc.record(
      id,
      currentUser,
      'pr.' + status,
      `${status === 'open' ? 'reopened' : 'closed'} pull request #${pullRequest.number}`,
    );

    return { ok: true };
  }
}

/** Create a project by cloning an existing Git repository URL (reachable from the server) */
@Controller('projects-import')
export class GitImportController {
  constructor(
    private svc: ProjectsService,
    private git: GitService,
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(ProjectMember) private members: Repository<ProjectMember>,
  ) {}

  @Post()
  async importRepo(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const url = String(body.url || '').trim();

    if (!/^(https?:\/\/|ssh:\/\/|git@)/.test(url)) throw new BadRequestException('Invalid repository URL');

    const name = String(
      body.name ||
        url
          .split('/')
          .pop()
          ?.replace(/\.git$/, '') ||
        'imported',
    ).slice(0, 128);
    const project = await this.projects.save(
      this.projects.create({
        name,
        ownerId: currentUser.id,
        visibility: 'private',
        description: `Imported from ${url.replace(/\/\/[^@/]+@/, '//')}`,
      }),
    );

    await this.members.save(this.members.create({ projectId: project.id, userId: currentUser.id, role: 'owner' }));

    try {
      await this.git.clone(url, this.svc.dir(project.id));

      const branch = await this.git.currentBranch(this.svc.dir(project.id));

      await this.projects.update(project.id, { defaultBranch: branch });
    } catch (error) {
      await this.projects.delete(project.id);
      fs.rmSync(this.svc.dir(project.id), { recursive: true, force: true });

      throw error;
    }

    this.svc.record(project.id, currentUser, 'project.imported', `imported repository`);

    return project;
  }
}
