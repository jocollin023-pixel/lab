import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UnauthorizedException,
  ForbiddenException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as path from 'path';
import * as bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { ILike, Repository } from 'typeorm';
import { AuthUser, COOKIE_NAME, CurrentUser, invalidateUserCache, Public, signToken } from '../common/auth';
import { encryptSecret, rateLimit, TooManyRequestsException } from '../common/util';
import { config } from '../config';
import { AuditService, SettingsService } from '../core/core.services';
import { Notification, Project, User, UserSetting } from '../entities';

/**
 * The visitor's address. Express reads X-Forwarded-For from the right and stops at the first address that is not a
 * trusted proxy (TRUST_PROXY); entries further left were sent by the visitor and can be invented.
 */
export function clientIp(req: Request) {
  return req.ip || '';
}

export function publicUser(user: User) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    reputation: user.reputation,
    role: user.role,
    // profile picture version (GET /api/users/:username/avatar?v=…), null when the user has none
    avatar: user.avatarAt ? new Date(user.avatarAt).getTime() : null,
  };
}

/* ---- profile pictures: data/avatars/<userId>.<ext> ---- */

const AVATAR_DIR = path.join(config.dataDir, 'avatars');
const AVATAR_MAX = 1024 * 1024;
/** Image types accepted, by their first bytes (never SVG: it can carry scripts) */
const AVATAR_TYPES: { ext: string; mime: string; test: (b: Buffer) => boolean }[] = [
  {
    ext: 'png',
    mime: 'image/png',
    test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  { ext: 'jpg', mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    ext: 'webp',
    mime: 'image/webp',
    test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
  { ext: 'gif', mime: 'image/gif', test: (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1')) },
];
const avatarFiles = (userId: string) =>
  AVATAR_TYPES.map((t) => ({ ...t, file: path.join(AVATAR_DIR, `${userId}.${t.ext}`) }));

function setAuthCookie(res: Response, token: string) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    maxAge: 7 * 24 * 3600 * 1000,
  });
}

@Controller('auth')
export class AuthController {
  constructor(
    @InjectRepository(User) private users: Repository<User>,
    private settings: SettingsService,
    private audit: AuditService,
  ) {}

  @Public()
  @Post('register')
  async register(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!(await this.settings.get('registrationOpen'))) throw new ForbiddenException('Registration is closed');

    if (!rateLimit('reg:' + clientIp(req), 10, 3600_000)) throw new TooManyRequestsException();

    const username = String(body.username || '').trim();
    const email = String(body.email || '')
      .trim()
      .toLowerCase();
    const password = String(body.password || '');

    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username))
      throw new BadRequestException('Username: 3-32 letters, digits, _ . -');

    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new BadRequestException('Invalid email');

    if (password.length < 8) throw new BadRequestException('Password must be at least 8 characters');

    if (await this.users.findOne({ where: [{ username: ILike(username) }, { email }] })) {
      throw new ConflictException('Username or email already in use');
    }

    const user = await this.users.save(
      this.users.create({
        username,
        email,
        passwordHash: await bcrypt.hash(password, 10),
        displayName: String(body.displayName || username).slice(0, 128),
        role: 'user',
      }),
    );

    this.audit.record(user, 'user.register', username, {}, clientIp(req));
    setAuthCookie(res, signToken(user));

    return publicUser(user);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ip = clientIp(req);

    if (!rateLimit('login:' + ip, 20, 600_000)) throw new TooManyRequestsException('Too many attempts, try later');

    const login = String(body.username || '').trim();
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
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

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE_NAME, { path: '/' });

    return { ok: true };
  }

  @Public()
  @Get('me')
  async me(@CurrentUser() currentUser?: AuthUser) {
    if (!currentUser) return { user: null };

    const u = await this.users
      .createQueryBuilder('u')
      .addSelect('u.hubTokenEnc')
      .where('u.id = :id', { id: currentUser.id })
      .getOne();

    if (!u) return { user: null };

    return {
      user: {
        ...publicUser(u),
        email: u.email,
        bio: u.bio,
        status: u.status,
        createdAt: u.createdAt,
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
  ) {}

  @Public()
  @Get('settings/public')
  publicSettings() {
    return this.settings.publicSettings();
  }

  @Put('me')
  async updateMe(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const patch: Partial<User> = {};

    if (body.displayName !== undefined) patch.displayName = String(body.displayName).slice(0, 128);

    if (body.bio !== undefined) patch.bio = String(body.bio).slice(0, 2000);

    if (body.email !== undefined) {
      const email = String(body.email).trim().toLowerCase();

      if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new BadRequestException('Invalid email');

      const other = await this.users.findOne({ where: { email } });

      if (other && other.id !== currentUser.id) throw new ConflictException('Email already in use');

      patch.email = email;
    }

    await this.users.update(currentUser.id, patch);

    return { ok: true };
  }

  /** Upload a profile picture (PNG, JPEG, WebP or GIF up to 1 MB; the page crops and shrinks it to 256×256 first) */
  @Post('me/avatar')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AVATAR_MAX } }))
  async uploadAvatar(@CurrentUser() currentUser: AuthUser, @UploadedFile() file: Express.Multer.File) {
    if (!file?.buffer?.length) throw new BadRequestException('No file');

    const type = AVATAR_TYPES.find((t) => t.test(file.buffer));

    if (!type) throw new BadRequestException('The picture must be a PNG, JPEG, WebP or GIF image');

    fs.mkdirSync(AVATAR_DIR, { recursive: true });

    for (const f of avatarFiles(currentUser.id)) fs.rmSync(f.file, { force: true });

    fs.writeFileSync(path.join(AVATAR_DIR, `${currentUser.id}.${type.ext}`), file.buffer);

    const avatarAt = new Date();

    await this.users.update(currentUser.id, { avatarAt });
    invalidateUserCache(currentUser.id);

    return { avatar: avatarAt.getTime() };
  }

  @Delete('me/avatar')
  async deleteAvatar(@CurrentUser() currentUser: AuthUser) {
    for (const f of avatarFiles(currentUser.id)) fs.rmSync(f.file, { force: true });

    await this.users.update(currentUser.id, { avatarAt: null });
    invalidateUserCache(currentUser.id);

    return { avatar: null };
  }

  /** A user's profile picture. The URL carries ?v=<version>, so it can be cached for good */
  @Public()
  @Get('users/:username/avatar')
  async avatar(@Param('username') username: string, @Res() res: Response) {
    const user = await this.users.findOne({ where: { username } });
    const f = user?.avatarAt ? avatarFiles(user.id).find((x) => fs.existsSync(x.file)) : undefined;

    if (!f) {
      res.status(404).end();

      return;
    }

    res.setHeader('Content-Type', f.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    fs.createReadStream(f.file).pipe(res);
  }

  @Put('me/password')
  async changePassword(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.passwordHash')
      .where('u.id = :id', { id: currentUser.id })
      .getOne();

    if (!user || !(await bcrypt.compare(String(body.currentPassword || ''), user.passwordHash))) {
      throw new BadRequestException('Current password is incorrect');
    }

    if (String(body.newPassword || '').length < 8)
      throw new BadRequestException('Password must be at least 8 characters');

    await this.users.update(currentUser.id, { passwordHash: await bcrypt.hash(body.newPassword, 10) });
    this.audit.record(currentUser, 'user.password_changed', currentUser.username);

    return { ok: true };
  }

  /** Link the user's personal py-node-hub API key (used for pip installs and uploads) */
  @Put('me/hub-token')
  async setHubToken(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const token = String(body.token || '').trim();

    await this.users.update(currentUser.id, { hubTokenEnc: token ? encryptSecret(token) : null });
    invalidateUserCache(currentUser.id);
    this.audit.record(currentUser, token ? 'registry.token_linked' : 'registry.token_unlinked', currentUser.username);

    return { ok: true, hubLinked: !!token };
  }

  @Get('me/settings')
  async mySettings(@CurrentUser() currentUser: AuthUser) {
    return (await this.userSettings.findOne({ where: { userId: currentUser.id } }))?.data ?? {};
  }

  @Put('me/settings')
  async saveMySettings(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    const cur = (await this.userSettings.findOne({ where: { userId: currentUser.id } }))?.data ?? {};
    const data = { ...cur, ...(body || {}) };

    delete (data as any).language; // language is platform-wide and admin-only
    await this.userSettings.save({ userId: currentUser.id, data });

    return data;
  }

  @Get('me/quota')
  quota(@CurrentUser() currentUser: AuthUser) {
    return this.settings.quotaFor(currentUser.id);
  }

  @Get('users/search')
  async search(@Query('q') q: string) {
    if (!q || q.length < 1) return [];

    const rows = await this.users.find({
      where: [
        { username: ILike(`%${q}%`), status: 'active' },
        { displayName: ILike(`%${q}%`), status: 'active' },
      ],
      take: 10,
    });

    return rows.map(publicUser);
  }

  @Public()
  @Get('users/:username')
  async profile(@Param('username') username: string) {
    const u = await this.users.findOne({ where: { username } });

    if (!u) throw new NotFoundException();

    const projects = await this.projects.find({
      where: { ownerId: u.id, visibility: 'public', archived: false },
      order: { updatedAt: 'DESC' },
      take: 50,
    });

    return { user: { ...publicUser(u), bio: u.bio, createdAt: u.createdAt }, projects };
  }

  /* ---- notifications ---- */

  @Get('notifications')
  async list(@CurrentUser() currentUser: AuthUser, @Query('unread') unread?: string) {
    const where: any = { userId: currentUser.id };

    if (unread === '1') where.read = false;

    const [items, unreadCount] = await Promise.all([
      this.notifications.find({ where, order: { createdAt: 'DESC' }, take: 100 }),
      this.notifications.count({ where: { userId: currentUser.id, read: false } }),
    ]);

    return { items, unreadCount };
  }

  @Post('notifications/read')
  @HttpCode(200)
  async markRead(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    if (Array.isArray(body.ids) && body.ids.length) {
      for (const id of body.ids) await this.notifications.update({ id, userId: currentUser.id }, { read: true });
    } else {
      await this.notifications.update({ userId: currentUser.id, read: false }, { read: true });
    }

    return { ok: true };
  }
}
