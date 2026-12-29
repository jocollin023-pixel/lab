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
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, In, Repository } from 'typeorm';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { pageParams, randomToken } from '../common/util';
import { availableVersion } from '../compute/pythons';
import { NotificationsService } from '../core/core.services';
import { isMysql } from '../database';
import {
  NotebookComment,
  Project,
  ProjectInvitation,
  ProjectMember,
  ProjectRole,
  ProjectStar,
  User,
} from '../entities';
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
  async mine(@CurrentUser() currentUser: AuthUser, @Query('archived') archived?: string) {
    const memberships = await this.svc.members.find({ where: { userId: currentUser.id } });

    if (!memberships.length) return [];

    const roleOf = new Map(memberships.map((member) => [member.projectId, member.role]));
    const rows = await this.svc.projects.find({
      where: { id: In([...roleOf.keys()]), archived: archived === '1' },
      relations: ['owner'],
      order: { updatedAt: 'DESC' },
    });

    return rows.map((project) => ({ ...project, owner: publicUser(project.owner), myRole: roleOf.get(project.id) }));
  }

  /** Public project discovery */
  @Public()
  @Get('explore')
  async explore(@Query('q') q = '', @Query('sort') sort = 'updated', @Query('page') page = '1') {
    const take = 24;
    const qb = this.svc.projects
      .createQueryBuilder('p')
      .leftJoinAndSelect('p.owner', 'o')
      .where('p.visibility = :v AND p.archived = false', { v: 'public' });

    if (q) {
      qb.andWhere(
        new Brackets((b) =>
          b
            .where('LOWER(p.name) LIKE LOWER(:q)', { q: `%${q}%` })
            .orWhere('LOWER(p.description) LIKE LOWER(:q)')
            .orWhere(isMysql ? 'JSON_CONTAINS(p.tags, JSON_QUOTE(:raw))' : ':raw = ANY(p.tags)', {
              raw: q.toLowerCase(),
            }),
        ),
      );
    }

    qb.orderBy(sort === 'stars' ? 'p.starCount' : sort === 'forks' ? 'p.forkCount' : 'p.updatedAt', 'DESC')
      .skip((Math.max(1, Number(page)) - 1) * take)
      .take(take);

    const [rows, total] = await qb.getManyAndCount();

    return { items: rows.map((project) => ({ ...project, owner: publicUser(project.owner) })), total, pageSize: take };
  }

  @Post()
  create(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    if (currentUser.role === 'guest') throw new ForbiddenException('Guests cannot create projects');

    return this.svc.create(currentUser, body);
  }

  @Public()
  @Get(':id')
  async get(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string) {
    const access = await this.svc.require(currentUser, id, 'guest');
    const forkedFrom = access.project.forkedFromId
      ? await this.svc.projects.findOne({
          where: { id: access.project.forkedFromId },
          select: ['id', 'name', 'visibility'],
        })
      : null;
    const starred = currentUser
      ? !!(await this.stars.findOne({ where: { projectId: id, userId: currentUser.id } }))
      : false;

    return {
      ...access.project,
      owner: publicUser(access.project.owner),
      myRole: access.role,
      canExecute: access.canExecute,
      starred,
      // members and platform admins take part in the project chat
      canChat: !!currentUser && (!!access.member || currentUser.role === 'admin'),
      forkedFrom: forkedFrom && (forkedFrom.visibility === 'public' || currentUser) ? forkedFrom : null,
    };
  }

  @Put(':id')
  async update(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.svc.require(currentUser, id, 'admin');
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

    if (body.tags !== undefined)
      patch.tags = (Array.isArray(body.tags) ? body.tags : [])
        .map((t: any) => String(t).toLowerCase().slice(0, 32))
        .slice(0, 10);

    if (body.resources !== undefined) {
      patch.resources = {
        cpu: Number(body.resources.cpu) || undefined,
        memoryMb: Number(body.resources.memoryMb) || undefined,
        gpus: Math.max(0, Math.round(Number(body.resources.gpus) || 0)) || undefined,
      };
    }

    if (
      patch.visibility &&
      patch.visibility !== access.project.visibility &&
      access.role !== 'owner' &&
      currentUser.role !== 'admin'
    ) {
      throw new ForbiddenException('Only the owner can change visibility');
    }

    await this.svc.projects.update(id, patch);

    const changes = Object.keys(patch).join(', ');

    this.svc.record(id, currentUser, 'project.updated', `updated ${changes}`);

    return this.svc.projects.findOne({ where: { id } });
  }

  @Delete(':id')
  async remove(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    await this.svc.remove(currentUser, id);

    return { ok: true };
  }

  @Post(':id/fork')
  fork(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.fork(currentUser, id, body?.name);
  }

  @Post(':id/star')
  @HttpCode(200)
  async star(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    await this.svc.require(currentUser, id, 'guest');

    const existing = await this.stars.findOne({ where: { projectId: id, userId: currentUser.id } });

    if (existing) {
      await this.stars.delete(existing.id);
      await this.svc.projects.decrement({ id }, 'starCount', 1);

      return { starred: false };
    }

    await this.stars.save({ projectId: id, userId: currentUser.id });
    await this.svc.projects.increment({ id }, 'starCount', 1);

    return { starred: true };
  }

  @Public()
  @Get(':id/activity')
  async activity(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    await this.svc.require(currentUser, id, 'viewer');

    const p = pageParams(page, pageSize, 20);
    const [[rows, total], contributors] = await Promise.all([
      this.svc.listActivity(id, p.skip, p.take),
      this.svc.activityContributors(id),
    ]);

    return {
      items: rows.map((row) => ({ ...row, user: row.user ? publicUser(row.user) : null })),
      total,
      page: p.page,
      pageSize: p.take,
      contributors: contributors.map(publicUser),
    };
  }

  /* ------------------------------------------------------------- members */

  @Get(':id/members')
  async members(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    await this.svc.require(currentUser, id, 'viewer');

    const rows = await this.svc.members.find({
      where: { projectId: id },
      relations: ['user'],
      order: { createdAt: 'ASC' },
    });
    const pending = await this.invitations.find({
      where: { projectId: id, status: 'pending' },
      order: { createdAt: 'DESC' },
    });
    const invited = pending.filter((invitation) => invitation.invitedUserId);
    const invitedUsers = invited.length
      ? await this.users.find({ where: { id: In(invited.map((invitation) => invitation.invitedUserId!)) } })
      : [];

    return {
      members: rows.map((member) => ({
        id: member.id,
        role: member.role,
        canExecute: member.canExecute,
        user: publicUser(member.user),
        createdAt: member.createdAt,
      })),
      invitations: invited.map((invitation) => ({
        ...invitation,
        user:
          invitedUsers.find((user) => user.id === invitation.invitedUserId) &&
          publicUser(invitedUsers.find((user) => user.id === invitation.invitedUserId)!),
      })),
      links: pending
        .filter((invitation) => invitation.token)
        .map((invitation) => ({
          id: invitation.id,
          token: invitation.token,
          role: invitation.role,
          expiresAt: invitation.expiresAt,
          createdAt: invitation.createdAt,
        })),
    };
  }

  @Post(':id/invitations')
  async invite(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.svc.require(currentUser, id, 'admin');
    const role: ProjectRole = ROLES.includes(body.role) ? body.role : 'editor';
    const who = String(body.user || '').trim();
    const target = await this.users.findOne({ where: [{ username: who }, { email: who.toLowerCase() }] });

    if (!target) throw new NotFoundException('User not found');

    if (await this.svc.members.findOne({ where: { projectId: id, userId: target.id } })) {
      throw new BadRequestException('User is already a member');
    }

    await this.invitations.update(
      { projectId: id, invitedUserId: target.id, status: 'pending' },
      { status: 'revoked' },
    );

    const inv = await this.invitations.save(
      this.invitations.create({ projectId: id, invitedUserId: target.id, role, invitedById: currentUser.id }),
    );

    await this.notify.notify(target.id, {
      type: 'project.invitation',
      title: `${currentUser.username} invited you to "${access.project.name}"`,
      body: `Role: ${role}`,
      link: `/invitations`,
    });
    this.svc.record(id, currentUser, 'member.invited', `invited ${target.username} as ${role}`);

    return inv;
  }

  /** Shareable link: anyone logged in who opens it joins with the given role */
  @Post(':id/links')
  async createLink(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'admin');

    const role: ProjectRole = ['viewer', 'guest', 'editor'].includes(body.role) ? body.role : 'viewer';
    const days = Number(body.expiresInDays) || 0;
    const inv = await this.invitations.save(
      this.invitations.create({
        projectId: id,
        token: randomToken(16),
        role,
        invitedById: currentUser.id,
        expiresAt: days > 0 ? new Date(Date.now() + days * 86400_000) : null,
      }),
    );

    this.svc.record(id, currentUser, 'link.created', `created a ${role} share link`);

    return inv;
  }

  @Delete(':id/invitations/:inv')
  async revoke(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Param('inv') inv: string) {
    await this.svc.require(currentUser, id, 'admin');
    await this.invitations.update({ id: inv, projectId: id }, { status: 'revoked' });

    return { ok: true };
  }

  @Put(':id/members/:memberId')
  async updateMember(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Param('memberId') memberId: string,
    @Body() body: any,
  ) {
    const access = await this.svc.require(currentUser, id, 'admin');
    const member = await this.svc.members.findOne({ where: { id: memberId, projectId: id }, relations: ['user'] });
    const patch: Partial<ProjectMember> = {};

    if (!member) throw new NotFoundException();

    if (member.role === 'owner') throw new ForbiddenException('The owner role cannot be changed here');

    if (body.role !== undefined) {
      if (!ROLES.includes(body.role)) throw new BadRequestException('Invalid role');

      if (body.role === 'admin' && access.role !== 'owner' && currentUser.role !== 'admin')
        throw new ForbiddenException('Only the owner can add admins');

      patch.role = body.role;
    }

    if (body.canExecute !== undefined) patch.canExecute = !!body.canExecute;

    await this.svc.members.update(member.id, patch);
    this.svc.record(id, currentUser, 'member.updated', `changed ${member.user.username}: ${JSON.stringify(patch)}`);

    return { ok: true };
  }

  @Delete(':id/members/:memberId')
  async removeMember(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Param('memberId') memberId: string,
  ) {
    const member = await this.svc.members.findOne({ where: { id: memberId, projectId: id }, relations: ['user'] });

    if (!member) throw new NotFoundException();

    if (member.userId !== currentUser.id) await this.svc.require(currentUser, id, 'admin'); // anyone may leave

    if (member.role === 'owner') throw new ForbiddenException('The owner cannot be removed');

    await this.svc.members.delete(member.id);
    this.svc.record(id, currentUser, 'member.removed', `removed ${member.user.username}`);

    return { ok: true };
  }

  @Post(':id/transfer')
  @HttpCode(200)
  async transfer(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.svc.require(currentUser, id, 'owner');
    const target = await this.users.findOne({ where: { username: String(body.username || '') } });

    if (!target) throw new NotFoundException('User not found');

    await this.svc.members.update({ projectId: id, role: 'owner' }, { role: 'admin' });

    const existing = await this.svc.members.findOne({ where: { projectId: id, userId: target.id } });

    if (existing) await this.svc.members.update(existing.id, { role: 'owner' });
    else await this.svc.members.save({ projectId: id, userId: target.id, role: 'owner' });

    await this.svc.projects.update(id, { ownerId: target.id });
    this.svc.record(id, currentUser, 'project.transferred', `transferred ownership to ${target.username}`);
    await this.notify.notify(target.id, {
      type: 'project.transfer',
      title: `You now own "${access.project.name}"`,
      link: `/projects/${id}`,
    });

    return { ok: true };
  }

  /* ---------------------------------------------------- notebook comments */

  @Public()
  @Get(':id/comments')
  async listComments(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('path') path: string,
  ) {
    await this.svc.require(currentUser, id, 'viewer');

    const rows = await this.comments.find({
      where: { projectId: id, path },
      relations: ['user'],
      order: { createdAt: 'ASC' },
    });

    return rows.map((row) => ({ ...row, user: publicUser(row.user) }));
  }

  @Post(':id/comments')
  async addComment(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.svc.require(currentUser, id, 'viewer');
    const text = String(body.body || '').trim();

    if (!text) throw new BadRequestException('Comment is empty');

    const c = await this.comments.save(
      this.comments.create({
        projectId: id,
        path: String(body.path || ''),
        cellIndex: body.cellIndex ?? null,
        userId: currentUser.id,
        body: text.slice(0, 10000),
      }),
    );

    this.svc.record(id, currentUser, 'comment.added', `commented on ${c.path}`);

    const link = `/projects/${id}?file=${encodeURIComponent(c.path)}`;

    await this.notify.notifyMentions(text, currentUser.id, {
      type: 'mention',
      title: `${currentUser.username} mentioned you in ${access.project.name}`,
      body: text.slice(0, 200),
      link,
    });

    if (access.project.ownerId !== currentUser.id) {
      await this.notify.notify(access.project.ownerId, {
        type: 'comment',
        title: `${currentUser.username} commented on ${c.path}`,
        body: text.slice(0, 200),
        link,
      });
    }

    return c;
  }

  @Put(':id/comments/:cid')
  async resolveComment(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Body() body: any,
  ) {
    const c = await this.comments.findOne({ where: { id: cid, projectId: id } });

    if (!c) throw new NotFoundException();

    if (c.userId !== currentUser.id) await this.svc.require(currentUser, id, 'editor');

    await this.comments.update(cid, { resolved: !!body.resolved });

    return { ok: true };
  }

  @Delete(':id/comments/:cid')
  async deleteComment(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Param('cid') cid: string) {
    const c = await this.comments.findOne({ where: { id: cid, projectId: id } });

    if (!c) throw new NotFoundException();

    if (c.userId !== currentUser.id) await this.svc.require(currentUser, id, 'admin');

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
  async mine(@CurrentUser() currentUser: AuthUser) {
    const rows = await this.invitations.find({
      where: { invitedUserId: currentUser.id, status: 'pending' },
      relations: ['project'],
      order: { createdAt: 'DESC' },
    });

    return rows.map((invitation) => ({
      id: invitation.id,
      role: invitation.role,
      createdAt: invitation.createdAt,
      project: { id: invitation.project.id, name: invitation.project.name },
    }));
  }

  @Post(':id/accept')
  @HttpCode(200)
  async accept(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const inv = await this.invitations.findOne({
      where: { id, invitedUserId: currentUser.id, status: 'pending' },
      relations: ['project'],
    });

    if (!inv) throw new NotFoundException('Invitation not found');

    await this.join(currentUser, inv.projectId, inv.role);
    await this.invitations.update(id, { status: 'accepted' });
    await this.notify.notify(inv.invitedById, {
      type: 'project.joined',
      title: `${currentUser.username} joined "${inv.project.name}"`,
      link: `/projects/${inv.projectId}`,
    });

    return { projectId: inv.projectId };
  }

  @Post(':id/decline')
  @HttpCode(200)
  async decline(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    await this.invitations.update({ id, invitedUserId: currentUser.id, status: 'pending' }, { status: 'declined' });

    return { ok: true };
  }

  @Post('link/:token')
  @HttpCode(200)
  async redeem(@CurrentUser() currentUser: AuthUser, @Param('token') token: string) {
    const inv = await this.invitations.findOne({ where: { token, status: 'pending' } });

    if (!inv || (inv.expiresAt && inv.expiresAt < new Date()))
      throw new NotFoundException('Link is invalid or expired');

    await this.join(currentUser, inv.projectId, inv.role);

    return { projectId: inv.projectId };
  }

  private async join(currentUser: AuthUser, projectId: string, role: ProjectRole) {
    const existing = await this.svc.members.findOne({ where: { projectId, userId: currentUser.id } });

    if (existing) {
      if (RANK[existing.role] < RANK[role]) await this.svc.members.update(existing.id, { role });
    } else {
      await this.svc.members.save(this.svc.members.create({ projectId, userId: currentUser.id, role }));
      this.svc.record(projectId, currentUser, 'member.joined', `${currentUser.username} joined as ${role}`);
    }
  }
}
