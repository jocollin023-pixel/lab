import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, LessThan, Repository } from 'typeorm';
import { AuthUser, CurrentUser } from '../common/auth';
import { TtlCache } from '../common/ttl-cache';
import { NotificationsService } from '../core/core.services';
import { ChatMessage, ProjectMember, User } from '../entities';
import { ProjectsService } from '../projects/projects.service';
import { userColor } from './colors';

const MAX_LEN = 4000;
const PAGE = 50;

/** Flood limit: at most FLOOD_MAX messages per person in FLOOD_WINDOW_MS */
const FLOOD_MAX = 10;
const FLOOD_WINDOW_MS = 10_000;

export interface ChatMessageDto {
  id: string;
  projectId: string;
  user: { id: string; username: string; displayName: string; color: string };
  body: string;
  file: string | null;
  deleted: boolean;
  createdAt: Date;
}

/**
 * Project chat: the people working on a project talk while they edit together.
 * Members of the project (any role) and platform administrators take part; messages are kept in the database.
 * Live delivery, presence and "typing…" go through the /collab socket (CollabGateway).
 */
@Injectable()
export class ChatService {
  /** Send times of each person's recent messages (flood limit) */
  private recent = new TtlCache<number[]>(FLOOD_WINDOW_MS, 20_000);

  constructor(
    @InjectRepository(ChatMessage) private repo: Repository<ChatMessage>,
    @InjectRepository(ProjectMember) private members: Repository<ProjectMember>,
    @InjectRepository(User) private users: Repository<User>,
    private projects: ProjectsService,
    private notifications: NotificationsService,
  ) {}

  /** Members and administrators only (visitors of a public project cannot read or post) */
  async requireChat(user: AuthUser | null | undefined, projectId: string) {
    if (!user) throw new ForbiddenException('Login required');

    const a = await this.projects.access(user, projectId);

    if (!a.role || (!a.member && user.role !== 'admin')) throw new NotFoundException('Project not found');

    return a;
  }

  dto(message: ChatMessage, u?: User | null): ChatMessageDto {
    const author = u || message.user;

    return {
      id: message.id,
      projectId: message.projectId,
      file: message.file,
      deleted: message.deleted,
      createdAt: message.createdAt,
      body: message.deleted ? '' : message.body,
      user: {
        id: message.userId,
        username: author?.username || '?',
        displayName: author?.displayName || '',
        color: userColor(message.userId),
      },
    };
  }

  /** Newest messages (or the page before a message's time), oldest first */
  async history(projectId: string, before?: string): Promise<ChatMessageDto[]> {
    const where: any = { projectId };

    if (before) {
      const d = new Date(before);

      if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid date');

      where.createdAt = LessThan(d);
    }

    const rows = await this.repo.find({ where, relations: ['user'], order: { createdAt: 'DESC' }, take: PAGE });

    return rows.reverse().map((message) => this.dto(message));
  }

  async send(user: AuthUser, projectId: string, body: string, file?: string | null): Promise<ChatMessageDto> {
    const text = String(body || '')
      .replace(/\r\n/g, '\n')
      .trim();

    if (!text) throw new BadRequestException('Empty message');

    if (text.length > MAX_LEN) throw new BadRequestException(`Messages are limited to ${MAX_LEN} characters`);

    // at most 10 messages in 10 seconds per person
    const now = Date.now();
    const times = (this.recent.get(user.id) || []).filter((t) => now - t < FLOOD_WINDOW_MS);

    if (times.length >= FLOOD_MAX) throw new BadRequestException('You are sending messages too fast');

    times.push(now);
    this.recent.set(user.id, times);

    const access = await this.requireChat(user, projectId);
    const f = file ? String(file).replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 512) : null;
    const saved = await this.repo.save(this.repo.create({ projectId, userId: user.id, body: text, file: f || null }));
    const author = await this.users.findOne({ where: { id: user.id } });

    this.notifyMentions(user, access.project, text).catch(() => undefined);

    return this.dto(saved, author);
  }

  /** Authors delete their own messages; project admins and platform admins delete any */
  async remove(user: AuthUser, projectId: string, id: string): Promise<ChatMessageDto> {
    const access = await this.requireChat(user, projectId);
    const message = await this.repo.findOne({ where: { id, projectId }, relations: ['user'] });

    if (!message) throw new NotFoundException();

    const moderator = user.role === 'admin' || access.role === 'owner' || access.role === 'admin';

    if (message.userId !== user.id && !moderator) throw new ForbiddenException('You can only delete your own messages');

    await this.repo.update(id, { deleted: true, body: '' });

    return this.dto({ ...message, deleted: true, body: '' } as ChatMessage);
  }

  /** @username of a project member → notification (other people are not told about private projects) */
  private async notifyMentions(author: AuthUser, project: { id: string; name: string }, text: string) {
    const names = [
      ...new Set([...text.matchAll(/(^|[^\w@])@([A-Za-z0-9_.-]{2,64})/g)].map((m) => m[2].toLowerCase())),
    ].slice(0, 20);

    if (!names.length) return;

    const members = await this.members.find({ where: { projectId: project.id }, relations: ['user'] });
    const targets = members.filter(
      (member) => member.user && member.userId !== author.id && names.includes(member.user.username.toLowerCase()),
    );

    await this.notifications.notifyMany(
      targets.map((member) => member.userId),
      {
        type: 'chat.mention',
        title: `${author.username} mentioned you in the chat of ${project.name}`,
        body: text.slice(0, 200),
        link: `/projects/${project.id}?chat=1`,
      },
    );
  }

  async usersById(ids: string[]) {
    if (!ids.length) return [];

    return this.users.find({ where: { id: In(ids) } });
  }
}

@Controller('projects/:id/chat')
export class ChatController {
  constructor(private chat: ChatService) {}

  /** Older messages (the socket delivers the latest ones and live traffic) */
  @Get()
  async list(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Query('before') before?: string) {
    await this.chat.requireChat(currentUser, id);

    return this.chat.history(id, before);
  }
}
