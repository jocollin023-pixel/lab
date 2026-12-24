import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Put,
  Query, Req, Res, UnauthorizedException, ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { ILike, Repository } from 'typeorm';
import { AuthUser, COOKIE_NAME, CurrentUser, invalidateUserCache, Public, signToken } from '../common/auth';
import { encryptSecret, rateLimit, TooManyRequestsException } from '../common/util';
import { config } from '../config';
import { AuditService, NotificationsService, SettingsService } from '../core/core.services';
import { Notification, Project, User, UserSetting } from '../entities';

export function clientIp(req: Request) {
  return (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '';
}

export function publicUser(u: User) {
  return { id: u.id, username: u.username, displayName: u.displayName, reputation: u.reputation, role: u.role };
}

function setAuthCookie(res: Response, token: string) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: 7 * 24 * 3600 * 1000,
  });
}

@Controller('auth')
export class AuthController {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    private settings: SettingsService,
    private audit: AuditService,
  ) {}

  @Public() @Post('register')
  async register(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!(await this.settings.get('registrationOpen'))) throw new ForbiddenException('Registration is closed');
    if (!rateLimit('reg:' + clientIp(req), 10, 3600_000)) throw new TooManyRequestsException();
    const username = String(body.username || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) throw new BadRequestException('Username: 3-32 letters, digits, _ . -');
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new BadRequestException('Invalid email');
    if (password.length < 8) throw new BadRequestException('Password must be at least 8 characters');
    if (await this.users.findOne({ where: [{ username: ILike(username) }, { email }] })) {
      throw new ConflictException('Username or email already in use');
    }
    const user = await this.users.save(
      this.users.create({
        username, email, passwordHash: await bcrypt.hash(password, 10),
        displayName: String(body.displayName || username).slice(0, 128), role: 'user',
      }),
    );
    this.audit.record(user, 'user.register', username, {}, clientIp(req));
    setAuthCookie(res, signToken(user));
    return publicUser(user);
  }

  @Public() @Post('login') @HttpCode(200)
  async login(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ip = clientIp(req);
    if (!rateLimit('login:' + ip, 20, 600_000)) throw new TooManyRequestsException('Too many attempts, try later');
    const login = String(body.username || '').trim();
    const user = await this.users
      .createQueryBuilder('u').addSelect('u.passwordHash')
      .where('lower(u.username) = lower(:l) OR lower(u.email) = lower(:l)', { l: login })
      .getOne();
    if (!user || !(await bcrypt.compare(String(body.password || ''), user.passwordHash))) {
      this.audit.record(null, 'auth.login_failed', login, {}, ip);
      throw new UnauthorizedException('Invalid username or password');
    }
    if (user.status !== 'active') throw new ForbiddenException('Account suspended');
    await this.users.update(user.id, { lastLoginAt: new Date() });
    this.audit.record(user, 'auth.login', user.username, {}, ip);
    setAuthCookie(res, signToken(user));
    return publicUser(user);
  }

  @Public() @Post('logout') @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return { ok: true };
  }

  @Public() @Get('me')
  async me(@CurrentUser() cu?: AuthUser) {
    if (!cu) return { user: null };
    const u = await this.users.createQueryBuilder('u').addSelect('u.hubTokenEnc').where('u.id = :id', { id: cu.id }).getOne();
    if (!u) return { user: null };
    return {
      user: {
        ...publicUser(u), email: u.email, bio: u.bio, status: u.status, createdAt: u.createdAt,
        hubLinked: !!u.hubTokenEnc,
      },
    };
  }
}

@Controller()
export class UsersController {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    @InjectRepository(UserSetting) private userSettings: Repository<UserSetting>,
    @InjectRepository(Project) private projects: Repository<Project>,
    @InjectRepository(Notification) private notifications: Repository<Notification>,
    private settings: SettingsService,
    private audit: AuditService,
    private notify: NotificationsService,
  ) {}

  @Public() @Get('settings/public')
  publicSettings() {
    return this.settings.publicSettings();
  }

  @Put('me')
  async updateMe(@CurrentUser() cu: AuthUser, @Body() body: any) {
    const patch: Partial<User> = {};
    if (body.displayName !== undefined) patch.displayName = String(body.displayName).slice(0, 128);
    if (body.bio !== undefined) patch.bio = String(body.bio).slice(0, 2000);
    if (body.email !== undefined) {
      const email = String(body.email).trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new BadRequestException('Invalid email');
      const other = await this.users.findOne({ where: { email } });
      if (other && other.id !== cu.id) throw new ConflictException('Email already in use');
      patch.email = email;
    }
    await this.users.update(cu.id, patch);
    return { ok: true };
  }

  @Put('me/password')
  async changePassword(@CurrentUser() cu: AuthUser, @Body() body: any) {
    const u = await this.users.createQueryBuilder('u').addSelect('u.passwordHash').where('u.id = :id', { id: cu.id }).getOne();
    if (!u || !(await bcrypt.compare(String(body.currentPassword || ''), u.passwordHash))) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (String(body.newPassword || '').length < 8) throw new BadRequestException('Password must be at least 8 characters');
    await this.users.update(cu.id, { passwordHash: await bcrypt.hash(body.newPassword, 10) });
    this.audit.record(cu, 'user.password_changed', cu.username);
    return { ok: true };
  }

  /** Link the user's personal py-node-hub API key (used for pip installs and uploads) */
  @Put('me/hub-token')
  async setHubToken(@CurrentUser() cu: AuthUser, @Body() body: any) {
    const token = String(body.token || '').trim();
    await this.users.update(cu.id, { hubTokenEnc: token ? encryptSecret(token) : null });
    invalidateUserCache(cu.id);
    this.audit.record(cu, token ? 'registry.token_linked' : 'registry.token_unlinked', cu.username);
    return { ok: true, hubLinked: !!token };
  }

  @Get('me/settings')
  async mySettings(@CurrentUser() cu: AuthUser) {
    return (await this.userSettings.findOne({ where: { userId: cu.id } }))?.data ?? {};
  }

  @Put('me/settings')
  async saveMySettings(@CurrentUser() cu: AuthUser, @Body() body: any) {
    const cur = (await this.userSettings.findOne({ where: { userId: cu.id } }))?.data ?? {};
    const data = { ...cur, ...(body || {}) };
    delete (data as any).language; // language is platform-wide and admin-only
    await this.userSettings.save({ userId: cu.id, data });
    return data;
  }

  @Get('me/quota')
  quota(@CurrentUser() cu: AuthUser) {
    return this.settings.quotaFor(cu.id);
  }

  @Get('users/search')
  async search(@Query('q') q: string) {
    if (!q || q.length < 1) return [];
    const rows = await this.users.find({
      where: [{ username: ILike(`%${q}%`), status: 'active' }, { displayName: ILike(`%${q}%`), status: 'active' }],
      take: 10,
    });
    return rows.map(publicUser);
  }

  @Public() @Get('users/:username')
  async profile(@Param('username') username: string) {
    const u = await this.users.findOne({ where: { username } });
    if (!u) throw new NotFoundException();
    const projects = await this.projects.find({
      where: { ownerId: u.id, visibility: 'public', archived: false }, order: { updatedAt: 'DESC' }, take: 50,
    });
    return { user: { ...publicUser(u), bio: u.bio, createdAt: u.createdAt }, projects };
  }

  /* ---- notifications ---- */

  @Get('notifications')
  async list(@CurrentUser() cu: AuthUser, @Query('unread') unread?: string) {
    const where: any = { userId: cu.id };
    if (unread === '1') where.read = false;
    const [items, unreadCount] = await Promise.all([
      this.notifications.find({ where, order: { createdAt: 'DESC' }, take: 100 }),
      this.notifications.count({ where: { userId: cu.id, read: false } }),
    ]);
    return { items, unreadCount };
  }

  @Post('notifications/read') @HttpCode(200)
  async markRead(@CurrentUser() cu: AuthUser, @Body() body: any) {
    if (Array.isArray(body.ids) && body.ids.length) {
      for (const id of body.ids) await this.notifications.update({ id, userId: cu.id }, { read: true });
    } else {
      await this.notifications.update({ userId: cu.id, read: false }, { read: true });
    }
    return { ok: true };
  }
}
