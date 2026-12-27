import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import * as jwt from 'jsonwebtoken';
import { Repository } from 'typeorm';
import { config } from '../config';
import { PlatformRole, User } from '../entities';
import { TtlCache } from './ttl-cache';

// kept from the platform's former name (PyLab): renaming it would log every user out
export const COOKIE_NAME = 'pylab_token';

export interface AuthUser {
  id: string;
  username: string;
  role: PlatformRole;
}

export const IS_PUBLIC = 'isPublic';
/** Route can be used without logging in (req.user may still be set) */
export const Public = () => SetMetadata(IS_PUBLIC, true);
export const ROLES = 'roles';
export const Roles = (...roles: PlatformRole[]) => SetMetadata(ROLES, roles);

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest().user as AuthUser | undefined;
});

export function signToken(user: { id: string; username: string; role: string }) {
  return jwt.sign({ sub: user.id, u: user.username, r: user.role }, config.jwtSecret, {
    expiresIn: config.jwtTtl as any,
  });
}

export function verifyToken(token: string): { sub: string; u: string; r: PlatformRole } | null {
  try {
    return jwt.verify(token, config.jwtSecret) as any;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};

  if (!header) return out;

  for (const part of header.split(';')) {
    const i = part.indexOf('=');

    if (i < 0) continue;

    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }

  return out;
}

export function tokenFromHeaders(headers: Record<string, any>): string | null {
  const auth = headers['authorization'];

  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice(7);

  return parseCookies(headers['cookie'])[COOKIE_NAME] || null;
}

/** Cache of user status lookups so every request doesn't hit the database */
const STATUS_CACHE_MS = 15_000;
const statusCache = new TtlCache<AuthUser | null>(STATUS_CACHE_MS, 50_000);

export function invalidateUserCache(userId: string) {
  statusCache.delete(userId);
}

@Injectable()
export class AuthService {
  constructor(@InjectRepository(User) private users: Repository<User>) {}

  /** Resolve the current user from headers; null if anonymous, invalid or suspended */
  async resolve(headers: Record<string, any>): Promise<AuthUser | null> {
    const token = tokenFromHeaders(headers);

    if (!token) return null;

    const payload = verifyToken(token);

    if (!payload) return null;

    const cached = statusCache.get(payload.sub);

    if (cached !== undefined) return cached;

    const u = await this.users.findOne({ where: { id: payload.sub } });
    const user = u && u.status === 'active' ? { id: u.id, username: u.username, role: u.role } : null;

    statusCache.set(payload.sub, user);

    return user;
  }
}

@Injectable()
export class GlobalAuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private auth: AuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();

    req.user = (await this.auth.resolve(req.headers)) || undefined;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);

    if (!req.user && !isPublic) throw new UnauthorizedException('Login required');

    const roles = this.reflector.getAllAndOverride<PlatformRole[]>(ROLES, [ctx.getHandler(), ctx.getClass()]);

    if (roles?.length && (!req.user || !roles.includes(req.user.role))) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
