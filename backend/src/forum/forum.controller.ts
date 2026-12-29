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
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectRepository } from '@nestjs/typeorm';
import type { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource, In, Repository } from 'typeorm';
import { AuthUser, CurrentUser, Public, Roles } from '../common/auth';
import { pageParams, randomToken, rateLimit, TooManyRequestsException } from '../common/util';
import { config } from '../config';
import { AuditService, NotificationsService, SettingsService } from '../core/core.services';
import { isMysql } from '../database';
import { ForumCategory, ForumPost, ForumReply, ForumTag, Project, Report, User, Vote } from '../entities';
import { publicUser } from '../users/users.controller';

const ATTACH_DIR = () => path.join(config.dataDir, 'attachments');
const ATTACH_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.py': 'text/plain',
  '.ipynb': 'application/json',
  '.zip': 'application/zip',
  '.json': 'application/json',
  '.log': 'text/plain',
};
const REP = { postUp: 5, replyUp: 10, down: -2, accepted: 15 };

@Controller('forum')
export class ForumController {
  constructor(
    @InjectRepository(ForumCategory) private categories: Repository<ForumCategory>,
    @InjectRepository(ForumPost) private posts: Repository<ForumPost>,
    @InjectRepository(ForumReply) private replies: Repository<ForumReply>,
    @InjectRepository(ForumTag) private tags: Repository<ForumTag>,
    @InjectRepository(Vote) private votes: Repository<Vote>,
    @InjectRepository(Report) private reports: Repository<Report>,
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(User) private users: Repository<User>,
    private ds: DataSource,
    private notify: NotificationsService,
    private settings: SettingsService,
    private audit: AuditService,
  ) {}

  private async guard(currentUser?: AuthUser) {
    if (!currentUser && !(await this.settings.get('guestAccess'))) throw new ForbiddenException('Login required');
  }

  @Public()
  @Get('categories')
  async listCategories(@CurrentUser() currentUser?: AuthUser) {
    await this.guard(currentUser);

    const cats = await this.categories.find({ order: { position: 'ASC' } });
    const counts = await this.posts
      .createQueryBuilder('p')
      .select('p.categoryId', 'id')
      .addSelect('COUNT(*)', 'n')
      .where('p.deleted = false')
      .groupBy('p.categoryId')
      .getRawMany();

    return cats.map((category) => ({
      ...category,
      postCount: Number(counts.find((count) => count.id === category.id)?.n || 0),
    }));
  }

  @Public()
  @Get('tags')
  async popularTags() {
    const rows = await this.posts
      .createQueryBuilder('p')
      .innerJoin('p.tags', 't')
      .select('t.name', 'name')
      .addSelect('COUNT(*)', 'uses')
      .where('p.deleted = false')
      .groupBy('t.name')
      .orderBy('uses', 'DESC')
      .limit(40)
      .getRawMany();

    return rows.map((row) => ({ name: row.name, count: Number(row.uses) }));
  }

  @Public()
  @Get('posts')
  async list(@CurrentUser() currentUser: AuthUser | undefined, @Query() q: any) {
    await this.guard(currentUser);

    // 10 discussions a page by default (?pageSize= up to 50)
    const { page, take } = pageParams(q.page, q.pageSize, 10, 50);
    const qb = this.posts
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.author', 'a')
      .leftJoinAndSelect('p.category', 'c')
      .leftJoinAndSelect('p.tags', 't')
      .where('p.deleted = false');

    if (q.category) qb.andWhere('c.slug = :slug', { slug: q.category });

    if (q.tag) {
      const tagged = qb
        .subQuery()
        .select('tp.id')
        .from(ForumPost, 'tp')
        .innerJoin('tp.tags', 'tt')
        .where('tt.name = :tag')
        .getQuery();

      qb.andWhere(`p.id IN ${tagged}`, { tag: String(q.tag).toLowerCase() });
    }

    if (q.author) qb.andWhere('a.username = :author', { author: q.author });

    if (q.projectId) qb.andWhere('p.projectId = :pid', { pid: q.projectId });

    if (q.q && isMysql) {
      // every word, anywhere in the title or body
      String(q.q)
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 20)
        .forEach((word, i) =>
          qb.andWhere(`(LOWER(p.title) LIKE LOWER(:word${i}) OR LOWER(p.body) LIKE LOWER(:word${i}))`, {
            [`word${i}`]: `%${word}%`,
          }),
        );
    } else if (q.q) {
      qb.andWhere(
        `(to_tsvector('simple', p.title || ' ' || p.body) @@ plainto_tsquery('simple', :q) OR p.title ILIKE :like)`,
        { q: q.q, like: `%${q.q}%` },
      );
    }

    if (q.sort === 'unanswered') qb.andWhere('p.isQuestion = true AND p.acceptedReplyId IS NULL AND p.replyCount = 0');

    qb.orderBy('p.pinned', 'DESC');

    if (q.sort === 'top') qb.addOrderBy('p.score', 'DESC');
    else if (q.sort === 'new') qb.addOrderBy('p.createdAt', 'DESC');
    else qb.addOrderBy('p.lastActivityAt', 'DESC');

    qb.skip((page - 1) * take).take(take);

    const [rows, total] = await qb.getManyAndCount();

    return {
      items: rows.map((post) => ({
        ...post,
        body: post.body.slice(0, 300),
        author: publicUser(post.author),
        tags: post.tags.map((tag) => tag.name),
      })),
      total,
      pageSize: take,
    };
  }

  private async resolveTags(names: any): Promise<ForumTag[]> {
    const list = Array.from(
      new Set(
        (Array.isArray(names) ? names : String(names || '').split(','))
          .map((t: any) =>
            String(t)
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9а-яё+#.\-]/gi, '')
              .slice(0, 32),
          )
          .filter(Boolean),
      ),
    ).slice(0, 5);
    const out: ForumTag[] = [];

    for (const name of list) {
      let t = await this.tags.findOne({ where: { name } });

      if (!t) t = await this.tags.save(this.tags.create({ name }));

      out.push(t);
    }

    return out;
  }

  /** Only public projects can be shared in posts: private content is never exposed */
  private async checkProjectLink(currentUser: AuthUser, projectId?: string | null) {
    if (!projectId) return null;

    const project = await this.projects.findOne({ where: { id: projectId } });

    if (!project) throw new BadRequestException('Linked project not found');

    if (project.visibility !== 'public') {
      throw new ForbiddenException(
        'Only public projects can be shared in the forum. Make the project public first (project settings).',
      );
    }

    return project;
  }

  @Post('posts')
  async create(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    if (!rateLimit('post:' + currentUser.id, 10, 600_000))
      throw new TooManyRequestsException('You are posting too fast');

    const cat = await this.categories.findOne({ where: { id: String(body.categoryId || '') } });

    if (!cat) throw new BadRequestException('Choose a category');

    const title = String(body.title || '').trim();
    const text = String(body.body || '').trim();

    if (title.length < 5) throw new BadRequestException('Title must be at least 5 characters');

    if (!text) throw new BadRequestException('Body is required');

    await this.checkProjectLink(currentUser, body.projectId);

    const post = await this.posts.save(
      this.posts.create({
        categoryId: cat.id,
        authorId: currentUser.id,
        title: title.slice(0, 200),
        body: text.slice(0, 100_000),
        isQuestion: body.isQuestion !== false,
        projectId: body.projectId || null,
        notebookPath: body.projectId && body.notebookPath ? String(body.notebookPath).slice(0, 1024) : null,
        tags: await this.resolveTags(body.tags),
        lastActivityAt: new Date(),
      }),
    );

    await this.notify.notifyMentions(text, currentUser.id, {
      type: 'mention',
      title: `${currentUser.username} mentioned you in "${post.title}"`,
      link: `/forum/${post.id}`,
    });

    return post;
  }

  @Public()
  @Get('posts/:id')
  async get(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string) {
    await this.guard(currentUser);

    const post = await this.posts.findOne({ where: { id }, relations: ['author', 'category', 'tags'] });

    if (!post || (post.deleted && currentUser?.role !== 'admin')) throw new NotFoundException('Post not found');

    this.posts.increment({ id }, 'viewCount', 1).catch(() => undefined);

    const replies = await this.replies.find({
      where: { postId: id },
      relations: ['author'],
      order: { createdAt: 'ASC' },
    });
    let myVotes: Record<string, number> = {};

    if (currentUser) {
      const v = await this.votes.find({
        where: { userId: currentUser.id, targetId: In([id, ...replies.map((reply) => reply.id)]) },
      });

      myVotes = Object.fromEntries(v.map((x) => [x.targetId, x.value]));
    }

    let project = null;

    if (post.projectId) {
      const p = await this.projects.findOne({ where: { id: post.projectId } });

      // A project that was made private later is hidden from the post
      if (p && p.visibility === 'public') project = { id: p.id, name: p.name, description: p.description };
    }

    return {
      ...post,
      author: publicUser(post.author),
      tags: post.tags.map((tag) => tag.name),
      project,
      myVotes,
      replies: replies.map((reply) => ({
        ...reply,
        body: reply.deleted ? '' : reply.body,
        author: publicUser(reply.author),
      })),
    };
  }

  @Put('posts/:id')
  async update(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const post = await this.posts.findOne({ where: { id }, relations: ['tags'] });

    if (!post || post.deleted) throw new NotFoundException();

    if (post.authorId !== currentUser.id && currentUser.role !== 'admin') throw new ForbiddenException();

    if (body.title !== undefined) post.title = String(body.title).trim().slice(0, 200);

    if (body.body !== undefined) post.body = String(body.body).slice(0, 100_000);

    if (body.categoryId) post.categoryId = body.categoryId;

    if (body.tags !== undefined) post.tags = await this.resolveTags(body.tags);

    if (body.projectId !== undefined) {
      await this.checkProjectLink(currentUser, body.projectId);
      post.projectId = body.projectId || null;
      post.notebookPath = body.projectId ? body.notebookPath || null : null;
    }

    await this.posts.save(post);

    return { ok: true };
  }

  @Delete('posts/:id')
  async remove(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const post = await this.posts.findOne({ where: { id } });

    if (!post) throw new NotFoundException();

    if (post.authorId !== currentUser.id && currentUser.role !== 'admin') throw new ForbiddenException();

    await this.posts.update(id, { deleted: true });

    if (currentUser.role === 'admin' && post.authorId !== currentUser.id)
      this.audit.record(currentUser, 'forum.post_removed', id, { title: post.title });

    return { ok: true };
  }

  @Post('posts/:id/moderate')
  @Roles('admin')
  @HttpCode(200)
  async moderate(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const patch: Partial<ForumPost> = {};

    if (body.pinned !== undefined) patch.pinned = !!body.pinned;

    if (body.locked !== undefined) patch.locked = !!body.locked;

    if (body.deleted !== undefined) patch.deleted = !!body.deleted;

    await this.posts.update(id, patch);
    this.audit.record(currentUser, 'forum.moderate', id, patch);

    return { ok: true };
  }

  @Post('posts/:id/replies')
  async reply(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    if (!rateLimit('reply:' + currentUser.id, 30, 600_000))
      throw new TooManyRequestsException('You are posting too fast');

    const post = await this.posts.findOne({ where: { id } });

    if (!post || post.deleted) throw new NotFoundException();

    if (post.locked && currentUser.role !== 'admin') throw new ForbiddenException('This discussion is locked');

    const text = String(body.body || '').trim();

    if (!text) throw new BadRequestException('Reply is empty');

    const r = await this.replies.save(
      this.replies.create({ postId: id, authorId: currentUser.id, body: text.slice(0, 100_000) }),
    );

    await this.posts.update(id, {
      replyCount: () => `${this.ds.driver.escape('replyCount')} + 1`,
      lastActivityAt: new Date(),
    } as any);

    const link = `/forum/${id}#reply-${r.id}`;

    if (post.authorId !== currentUser.id) {
      await this.notify.notify(post.authorId, {
        type: 'forum.reply',
        title: `${currentUser.username} replied to "${post.title}"`,
        body: text.slice(0, 200),
        link,
      });
    }

    await this.notify.notifyMentions(text, currentUser.id, {
      type: 'mention',
      title: `${currentUser.username} mentioned you in "${post.title}"`,
      body: text.slice(0, 200),
      link,
    });

    return r;
  }

  @Put('replies/:id')
  async editReply(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const reply = await this.replies.findOne({ where: { id } });

    if (!reply || reply.deleted) throw new NotFoundException();

    if (reply.authorId !== currentUser.id && currentUser.role !== 'admin') throw new ForbiddenException();

    await this.replies.update(id, { body: String(body.body || '').slice(0, 100_000) });

    return { ok: true };
  }

  @Delete('replies/:id')
  async deleteReply(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const reply = await this.replies.findOne({ where: { id } });

    if (!reply) throw new NotFoundException();

    if (reply.authorId !== currentUser.id && currentUser.role !== 'admin') throw new ForbiddenException();

    await this.replies.update(id, { deleted: true });
    await this.posts.decrement({ id: reply.postId }, 'replyCount', 1);

    return { ok: true };
  }

  @Post('vote')
  @HttpCode(200)
  async vote(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const targetType = body.targetType === 'reply' ? 'reply' : 'post';
    const value = Math.sign(Number(body.value) || 0);
    const repo: Repository<any> = targetType === 'post' ? this.posts : this.replies;
    const target = await repo.findOne({ where: { id: String(body.targetId) } });

    if (!target || target.deleted) throw new NotFoundException();

    if (target.authorId === currentUser.id) throw new BadRequestException('You cannot vote on your own content');

    const existing = await this.votes.findOne({ where: { userId: currentUser.id, targetType, targetId: target.id } });
    const old = existing?.value || 0;

    if (old === value) return { score: target.score, myVote: value };

    if (value === 0) await this.votes.delete(existing!.id);
    else await this.votes.save({ ...(existing || {}), userId: currentUser.id, targetType, targetId: target.id, value });

    const delta = value - old;

    await repo.update(target.id, { score: () => `score + ${delta}` } as any);

    const repOf = (v: number) => (v > 0 ? (targetType === 'post' ? REP.postUp : REP.replyUp) : v < 0 ? REP.down : 0);
    const repDelta = repOf(value) - repOf(old);

    if (repDelta) await this.users.update(target.authorId, { reputation: () => `reputation + ${repDelta}` } as any);

    return { score: target.score + delta, myVote: value };
  }

  @Post('posts/:id/accept')
  @HttpCode(200)
  async accept(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const post = await this.posts.findOne({ where: { id } });

    if (!post) throw new NotFoundException();

    if (post.authorId !== currentUser.id && currentUser.role !== 'admin')
      throw new ForbiddenException('Only the author can accept an answer');

    const replyId: string | null = body.replyId || null;

    if (post.acceptedReplyId) {
      const prev = await this.replies.findOne({ where: { id: post.acceptedReplyId } });

      if (prev && prev.authorId !== post.authorId)
        await this.users.decrement({ id: prev.authorId }, 'reputation', REP.accepted);
    }

    if (replyId) {
      const reply = await this.replies.findOne({ where: { id: replyId, postId: id } });

      if (!reply) throw new NotFoundException('Reply not found');

      if (reply.authorId !== post.authorId)
        await this.users.increment({ id: reply.authorId }, 'reputation', REP.accepted);

      await this.notify.notify(reply.authorId, {
        type: 'forum.accepted',
        title: `Your answer was accepted: "${post.title}"`,
        link: `/forum/${id}#reply-${reply.id}`,
      });
    }

    await this.posts.update(id, { acceptedReplyId: replyId });

    return { ok: true };
  }

  @Post('report')
  async report(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const reason = String(body.reason || '').trim();

    if (!reason) throw new BadRequestException('Please give a reason');

    return this.reports.save(
      this.reports.create({
        reporterId: currentUser.id,
        targetType: body.targetType === 'reply' ? 'reply' : 'post',
        targetId: String(body.targetId),
        reason: reason.slice(0, 2000),
      }),
    );
  }

  @Get('reports')
  @Roles('admin')
  async listReports(@Query('status') status = 'open') {
    const rows = await this.reports.find({
      where: status === 'all' ? {} : { status: status as any },
      relations: ['reporter'],
      order: { createdAt: 'DESC' },
      take: 200,
    });
    const out = [];

    for (const report of rows) {
      let excerpt = '';
      let postId = report.targetId;

      if (report.targetType === 'post')
        excerpt = (await this.posts.findOne({ where: { id: report.targetId } }))?.title || '(deleted)';
      else {
        const rep = await this.replies.findOne({ where: { id: report.targetId } });

        excerpt = rep?.body.slice(0, 200) || '(deleted)';
        postId = rep?.postId || '';
      }

      out.push({ ...report, reporter: publicUser(report.reporter), excerpt, postId });
    }

    return out;
  }

  @Post('reports/:id')
  @Roles('admin')
  @HttpCode(200)
  async resolveReport(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const report = await this.reports.findOne({ where: { id } });

    if (!report) throw new NotFoundException();

    if (body.removeContent) {
      if (report.targetType === 'post') await this.posts.update(report.targetId, { deleted: true });
      else await this.replies.update(report.targetId, { deleted: true });
    }

    await this.reports.update(id, { status: body.status === 'dismissed' ? 'dismissed' : 'resolved' });
    this.audit.record(currentUser, 'forum.report_resolved', id, { removed: !!body.removeContent });

    return { ok: true };
  }

  /* --------------------------------------------------------- attachments */

  @Post('attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }))
  async upload(@CurrentUser() currentUser: AuthUser, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file');

    const ext = path.extname(file.originalname).toLowerCase();

    if (!ATTACH_TYPES[ext]) throw new BadRequestException('File type not allowed');

    fs.mkdirSync(ATTACH_DIR(), { recursive: true });

    const name = randomToken(12) + ext;

    fs.writeFileSync(path.join(ATTACH_DIR(), name), file.buffer);
    this.audit.record(currentUser, 'forum.attachment', name, { original: file.originalname, size: file.size });

    return {
      url: `/api/forum/attachments/${name}`,
      name: file.originalname,
      image: ATTACH_TYPES[ext].startsWith('image/'),
    };
  }

  @Public()
  @Get('attachments/:name')
  attachment(@Param('name') name: string, @Res() res: Response) {
    if (!/^[a-f0-9]{24}\.[a-z0-9]+$/.test(name)) throw new NotFoundException();

    const file = path.join(ATTACH_DIR(), name);

    if (!fs.existsSync(file)) throw new NotFoundException();

    const type = ATTACH_TYPES[path.extname(name)] || 'application/octet-stream';

    res.setHeader('Content-Type', type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');

    if (!type.startsWith('image/')) res.setHeader('Content-Disposition', 'attachment');

    fs.createReadStream(file).pipe(res);
  }
}
