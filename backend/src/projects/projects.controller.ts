import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param,
  Post, Put, Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository } from 'typeorm';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { pageParams, randomToken } from '../common/util';
import { availableVersion } from '../compute/pythons';
import { NotificationsService } from '../core/core.services';
import { NotebookComment, Project, ProjectInvitation, ProjectMember, ProjectRole, ProjectStar, User } from '../entities';
import { publicUser } from '../users/users.controller';
import { ProjectsService, RANK } from './projects.service';

const ROLES: ProjectRole[] = ['admin', 'editor', 'viewer', 'guest'];

@Controller('projects')
export class ProjectsController {
  constructor(
    private svc: ProjectsService,
    private notify: NotificationsService,
    @InjectRepository(ProjectInvitation) private invitations: Repository<ProjectInvitation>,
    @InjectRepository(ProjectStar) private stars: Repository<ProjectStar>,
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(NotebookComment) private comments: Repository<NotebookComment>,
  ) {}

  /** Projects the user owns or is a member of */
  @Get()
  async mine(@CurrentUser() cu: AuthUser, @Query('archived') archived?: string) {
    const memberships = await this.svc.members.find({ where: { userId: cu.id } });
    if (!memberships.length) return [];
    const roleOf = new Map(memberships.map((m) => [m.projectId, m.role]));
    const rows = await this.svc.projects.find({
      where: { id: In([...roleOf.keys()]), archived: archived === '1' },
      relations: ['owner'], order: { updatedAt: 'DESC' },
    });
    return rows.map((p) => ({ ...p, owner: publicUser(p.owner), myRole: roleOf.get(p.id) }));
  }

  /** Public project discovery */
  @Public() @Get('explore')
  async explore(@Query('q') q = '', @Query('sort') sort = 'updated', @Query('page') page = '1') {
    const take = 24;
    const qb = this.svc.projects.createQueryBuilder('p').leftJoinAndSelect('p.owner', 'o')
      .where('p.visibility = :v AND p.archived = false', { v: 'public' });
    if (q) {
      qb.andWhere(new Brackets((b) => b.where('p.name ILIKE :q', { q: `%${q}%` })
        .orWhere('p.description ILIKE :q').orWhere(':raw = ANY(p.tags)', { raw: q.toLowerCase() })));
    }
    qb.orderBy(sort === 'stars' ? 'p.starCount' : sort === 'forks' ? 'p.forkCount' : 'p.updatedAt', 'DESC')
      .skip((Math.max(1, Number(page)) - 1) * take).take(take);
    const [rows, total] = await qb.getManyAndCount();
    return { items: rows.map((p) => ({ ...p, owner: publicUser(p.owner) })), total, pageSize: take };
  }

  @Post()
  create(@CurrentUser() cu: AuthUser, @Body() body: any) {
    if (cu.role === 'guest') throw new ForbiddenException('Guests cannot create projects');
    return this.svc.create(cu, body);
  }

  @Public() @Get(':id')
  async get(@CurrentUser() cu: AuthUser | undefined, @Param('id') id: string) {
    const a = await this.svc.require(cu, id, 'guest');
    const forkedFrom = a.project.forkedFromId
      ? await this.svc.projects.findOne({ where: { id: a.project.forkedFromId }, select: ['id', 'name', 'visibility'] })
      : null;
    const starred = cu ? !!(await this.stars.findOne({ where: { projectId: id, userId: cu.id } })) : false;
    return {
      ...a.project, owner: publicUser(a.project.owner), myRole: a.role, canExecute: a.canExecute, starred,
      // members and platform admins take part in the project chat
      canChat: !!cu && (!!a.member || cu.role === 'admin'),
      forkedFrom: forkedFrom && (forkedFrom.visibility === 'public' || cu) ? forkedFrom : null,
    };
  }

  @Put(':id')
  async update(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    const a = await this.svc.require(cu, id, 'admin');
    const patch: Partial<Project> = {};
    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (!n) throw new BadRequestException('Name is required');
      patch.name = n.slice(0, 128);
    }
    if (body.description !== undefined) patch.description = String(body.description).slice(0, 5000);
    if (body.visibility !== undefined) patch.visibility = body.visibility === 'public' ? 'public' : 'private';
    if (body.archived !== undefined) patch.archived = !!body.archived;
    if (body.stripNotebookOutputs !== undefined) patch.stripNotebookOutputs = !!body.stripNotebookOutputs;
    if (body.pythonVersion !== undefined) {
      const v = body.pythonVersion ? String(body.pythonVersion) : null;
      if (v && !availableVersion(v)) throw new BadRequestException(`Python ${v} is not installed on this server`);
      patch.pythonVersion = v;
    }
    if (body.tags !== undefined) patch.tags = (Array.isArray(body.tags) ? body.tags : []).map((t: any) => String(t).toLowerCase().slice(0, 32)).slice(0, 10);
    if (body.resources !== undefined) {
      patch.resources = { cpu: Number(body.resources.cpu) || undefined, memoryMb: Number(body.resources.memoryMb) || undefined, gpus: Math.max(0, Math.round(Number(body.resources.gpus) || 0)) || undefined };
    }
    if (patch.visibility && patch.visibility !== a.project.visibility && a.role !== 'owner' && cu.role !== 'admin') {
      throw new ForbiddenException('Only the owner can change visibility');
    }
    await this.svc.projects.update(id, patch);
    const changes = Object.keys(patch).join(', ');
    this.svc.record(id, cu, 'project.updated', `updated ${changes}`);
    return this.svc.projects.findOne({ where: { id } });
  }

  @Delete(':id')
  async remove(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    await this.svc.remove(cu, id);
    return { ok: true };
  }

  @Post(':id/fork')
  fork(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.fork(cu, id, body?.name);
  }

  @Post(':id/star') @HttpCode(200)
  async star(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    await this.svc.require(cu, id, 'guest');
    const existing = await this.stars.findOne({ where: { projectId: id, userId: cu.id } });
    if (existing) {
      await this.stars.delete(existing.id);
      await this.svc.projects.decrement({ id }, 'starCount', 1);
      return { starred: false };
    }
    await this.stars.save({ projectId: id, userId: cu.id });
    await this.svc.projects.increment({ id }, 'starCount', 1);
    return { starred: true };
  }

  @Public() @Get(':id/activity')
  async activity(@CurrentUser() cu: AuthUser | undefined, @Param('id') id: string, @Query('page') page?: string, @Query('pageSize') pageSize?: string) {
    await this.svc.require(cu, id, 'viewer');
    const p = pageParams(page, pageSize, 20);
    const [[rows, total], contributors] = await Promise.all([this.svc.listActivity(id, p.skip, p.take), this.svc.activityContributors(id)]);
    return {
      items: rows.map((r) => ({ ...r, user: r.user ? publicUser(r.user) : null })),
      total, page: p.page, pageSize: p.take,
      contributors: contributors.map(publicUser),
    };
  }

  /* ------------------------------------------------------------- members */

  @Get(':id/members')
  async members(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    await this.svc.require(cu, id, 'viewer');
    const rows = await this.svc.members.find({ where: { projectId: id }, relations: ['user'], order: { createdAt: 'ASC' } });
    const pending = await this.invitations.find({ where: { projectId: id, status: 'pending' }, order: { createdAt: 'DESC' } });
    const invited = pending.filter((i) => i.invitedUserId);
    const invitedUsers = invited.length ? await this.users.find({ where: { id: In(invited.map((i) => i.invitedUserId!)) } }) : [];
    return {
      members: rows.map((m) => ({ id: m.id, role: m.role, canExecute: m.canExecute, user: publicUser(m.user), createdAt: m.createdAt })),
      invitations: invited.map((i) => ({ ...i, user: invitedUsers.find((u) => u.id === i.invitedUserId) && publicUser(invitedUsers.find((u) => u.id === i.invitedUserId)!) })),
      links: pending.filter((i) => i.token).map((i) => ({ id: i.id, token: i.token, role: i.role, expiresAt: i.expiresAt, createdAt: i.createdAt })),
    };
  }

  @Post(':id/invitations')
  async invite(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    const a = await this.svc.require(cu, id, 'admin');
    const role: ProjectRole = ROLES.includes(body.role) ? body.role : 'editor';
    const who = String(body.user || '').trim();
    const target = await this.users.findOne({ where: [{ username: who }, { email: who.toLowerCase() }] });
    if (!target) throw new NotFoundException('User not found');
    if (await this.svc.members.findOne({ where: { projectId: id, userId: target.id } })) {
      throw new BadRequestException('User is already a member');
    }
    await this.invitations.update({ projectId: id, invitedUserId: target.id, status: 'pending' }, { status: 'revoked' });
    const inv = await this.invitations.save(this.invitations.create({ projectId: id, invitedUserId: target.id, role, invitedById: cu.id }));
    await this.notify.notify(target.id, {
      type: 'project.invitation', title: `${cu.username} invited you to "${a.project.name}"`,
      body: `Role: ${role}`, link: `/invitations`,
    });
    this.svc.record(id, cu, 'member.invited', `invited ${target.username} as ${role}`);
    return inv;
  }

  /** Shareable link: anyone logged in who opens it joins with the given role */
  @Post(':id/links')
  async createLink(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(cu, id, 'admin');
    const role: ProjectRole = ['viewer', 'guest', 'editor'].includes(body.role) ? body.role : 'viewer';
    const days = Number(body.expiresInDays) || 0;
    const inv = await this.invitations.save(this.invitations.create({
      projectId: id, token: randomToken(16), role, invitedById: cu.id,
      expiresAt: days > 0 ? new Date(Date.now() + days * 86400_000) : null,
    }));
    this.svc.record(id, cu, 'link.created', `created a ${role} share link`);
    return inv;
  }

  @Delete(':id/invitations/:inv')
  async revoke(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Param('inv') inv: string) {
    await this.svc.require(cu, id, 'admin');
    await this.invitations.update({ id: inv, projectId: id }, { status: 'revoked' });
    return { ok: true };
  }

  @Put(':id/members/:memberId')
  async updateMember(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: any) {
    const a = await this.svc.require(cu, id, 'admin');
    const m = await this.svc.members.findOne({ where: { id: memberId, projectId: id }, relations: ['user'] });
    if (!m) throw new NotFoundException();
    if (m.role === 'owner') throw new ForbiddenException('The owner role cannot be changed here');
    const patch: Partial<ProjectMember> = {};
    if (body.role !== undefined) {
      if (!ROLES.includes(body.role)) throw new BadRequestException('Invalid role');
      if (body.role === 'admin' && a.role !== 'owner' && cu.role !== 'admin') throw new ForbiddenException('Only the owner can add admins');
      patch.role = body.role;
    }
    if (body.canExecute !== undefined) patch.canExecute = !!body.canExecute;
    await this.svc.members.update(m.id, patch);
    this.svc.record(id, cu, 'member.updated', `changed ${m.user.username}: ${JSON.stringify(patch)}`);
    return { ok: true };
  }

  @Delete(':id/members/:memberId')
  async removeMember(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string) {
    const m = await this.svc.members.findOne({ where: { id: memberId, projectId: id }, relations: ['user'] });
    if (!m) throw new NotFoundException();
    if (m.userId !== cu.id) await this.svc.require(cu, id, 'admin'); // anyone may leave
    if (m.role === 'owner') throw new ForbiddenException('The owner cannot be removed');
    await this.svc.members.delete(m.id);
    this.svc.record(id, cu, 'member.removed', `removed ${m.user.username}`);
    return { ok: true };
  }

  @Post(':id/transfer') @HttpCode(200)
  async transfer(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    const a = await this.svc.require(cu, id, 'owner');
    const target = await this.users.findOne({ where: { username: String(body.username || '') } });
    if (!target) throw new NotFoundException('User not found');
    await this.svc.members.update({ projectId: id, role: 'owner' }, { role: 'admin' });
    const existing = await this.svc.members.findOne({ where: { projectId: id, userId: target.id } });
    if (existing) await this.svc.members.update(existing.id, { role: 'owner' });
    else await this.svc.members.save({ projectId: id, userId: target.id, role: 'owner' });
    await this.svc.projects.update(id, { ownerId: target.id });
    this.svc.record(id, cu, 'project.transferred', `transferred ownership to ${target.username}`);
    await this.notify.notify(target.id, { type: 'project.transfer', title: `You now own "${a.project.name}"`, link: `/projects/${id}` });
    return { ok: true };
  }

  /* ---------------------------------------------------- notebook comments */

  @Public() @Get(':id/comments')
  async listComments(@CurrentUser() cu: AuthUser | undefined, @Param('id') id: string, @Query('path') path: string) {
    await this.svc.require(cu, id, 'viewer');
    const rows = await this.comments.find({ where: { projectId: id, path }, relations: ['user'], order: { createdAt: 'ASC' } });
    return rows.map((c) => ({ ...c, user: publicUser(c.user) }));
  }

  @Post(':id/comments')
  async addComment(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    const a = await this.svc.require(cu, id, 'viewer');
    const text = String(body.body || '').trim();
    if (!text) throw new BadRequestException('Comment is empty');
    const c = await this.comments.save(this.comments.create({
      projectId: id, path: String(body.path || ''), cellIndex: body.cellIndex ?? null, userId: cu.id, body: text.slice(0, 10000),
    }));
    this.svc.record(id, cu, 'comment.added', `commented on ${c.path}`);
    const link = `/projects/${id}?file=${encodeURIComponent(c.path)}`;
    await this.notify.notifyMentions(text, cu.id, { type: 'mention', title: `${cu.username} mentioned you in ${a.project.name}`, body: text.slice(0, 200), link });
    if (a.project.ownerId !== cu.id) {
      await this.notify.notify(a.project.ownerId, { type: 'comment', title: `${cu.username} commented on ${c.path}`, body: text.slice(0, 200), link });
    }
    return c;
  }

  @Put(':id/comments/:cid')
  async resolveComment(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Param('cid') cid: string, @Body() body: any) {
    const c = await this.comments.findOne({ where: { id: cid, projectId: id } });
    if (!c) throw new NotFoundException();
    if (c.userId !== cu.id) await this.svc.require(cu, id, 'editor');
    await this.comments.update(cid, { resolved: !!body.resolved });
    return { ok: true };
  }

  @Delete(':id/comments/:cid')
  async deleteComment(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Param('cid') cid: string) {
    const c = await this.comments.findOne({ where: { id: cid, projectId: id } });
    if (!c) throw new NotFoundException();
    if (c.userId !== cu.id) await this.svc.require(cu, id, 'admin');
    await this.comments.delete(cid);
    return { ok: true };
  }
}

/** Invitations addressed to the current user and share-link redemption */
@Controller('invitations')
export class InvitationsController {
  constructor(
    private svc: ProjectsService,
    private notify: NotificationsService,
    @InjectRepository(ProjectInvitation) private invitations: Repository<ProjectInvitation>,
  ) {}

  @Get()
  async mine(@CurrentUser() cu: AuthUser) {
    const rows = await this.invitations.find({ where: { invitedUserId: cu.id, status: 'pending' }, relations: ['project'], order: { createdAt: 'DESC' } });
    return rows.map((r) => ({ id: r.id, role: r.role, createdAt: r.createdAt, project: { id: r.project.id, name: r.project.name } }));
  }

  @Post(':id/accept') @HttpCode(200)
  async accept(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    const inv = await this.invitations.findOne({ where: { id, invitedUserId: cu.id, status: 'pending' }, relations: ['project'] });
    if (!inv) throw new NotFoundException('Invitation not found');
    await this.join(cu, inv.projectId, inv.role);
    await this.invitations.update(id, { status: 'accepted' });
    await this.notify.notify(inv.invitedById, { type: 'project.joined', title: `${cu.username} joined "${inv.project.name}"`, link: `/projects/${inv.projectId}` });
    return { projectId: inv.projectId };
  }

  @Post(':id/decline') @HttpCode(200)
  async decline(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    await this.invitations.update({ id, invitedUserId: cu.id, status: 'pending' }, { status: 'declined' });
    return { ok: true };
  }

  @Post('link/:token') @HttpCode(200)
  async redeem(@CurrentUser() cu: AuthUser, @Param('token') token: string) {
    const inv = await this.invitations.findOne({ where: { token, status: 'pending' } });
    if (!inv || (inv.expiresAt && inv.expiresAt < new Date())) throw new NotFoundException('Link is invalid or expired');
    await this.join(cu, inv.projectId, inv.role);
    return { projectId: inv.projectId };
  }

  private async join(cu: AuthUser, projectId: string, role: ProjectRole) {
    const existing = await this.svc.members.findOne({ where: { projectId, userId: cu.id } });
    if (existing) {
      if (RANK[existing.role] < RANK[role]) await this.svc.members.update(existing.id, { role });
    } else {
      await this.svc.members.save(this.svc.members.create({ projectId, userId: cu.id, role }));
      this.svc.record(projectId, cu, 'member.joined', `${cu.username} joined as ${role}`);
    }
  }
}
