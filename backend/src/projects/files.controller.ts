import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { spawn } from 'child_process';
import type { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { assertName, safeJoin, walkFiles } from '../common/util';
import { ProjectsService } from './projects.service';

const HIDDEN = new Set(['.git']);
const MAX_TEXT = 5 * 1024 * 1024;

/** Quick open lists at most this many files */
const MAX_LISTED_FILES = 5000;

function isBinary(buf: Buffer) {
  const n = Math.min(buf.length, 8000);

  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;

  return false;
}

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.html': 'text/plain',
  '.ipynb': 'application/json',
};

@Controller('projects/:id/files')
export class FilesController {
  constructor(private svc: ProjectsService) {}

  /** List one directory (lazy tree) */
  @Public()
  @Get()
  async list(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string, @Query('path') rel = '') {
    await this.svc.require(currentUser, id, 'guest');

    const root = this.svc.dir(id);
    const dir = safeJoin(root, rel);

    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new NotFoundException('Directory not found');

    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => !HIDDEN.has(e.name))
      .map((e) => {
        const full = path.join(dir, e.name);
        let size = 0;
        let mtime = 0;

        try {
          const st = fs.statSync(full);

          size = st.size;
          mtime = st.mtimeMs;
        } catch {}

        return {
          name: e.name,
          path: path.relative(root, full).split(path.sep).join('/'),
          type: e.isDirectory() ? 'dir' : 'file',
          size,
          mtime,
        };
      })
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));

    return entries;
  }

  /** Flat list of all files (for quick open / job script picker) */
  @Public()
  @Get('all')
  async all(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string) {
    await this.svc.require(currentUser, id, 'guest');

    const out: string[] = [];

    for await (const file of walkFiles(this.svc.dir(id), { max: MAX_LISTED_FILES })) out.push(file.path);

    return out.sort();
  }

  @Public()
  @Get('content')
  async read(@CurrentUser() currentUser: AuthUser | undefined, @Param('id') id: string, @Query('path') rel: string) {
    await this.svc.require(currentUser, id, 'guest');

    const file = safeJoin(this.svc.dir(id), rel);

    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new NotFoundException('File not found');

    const st = fs.statSync(file);

    if (st.size > MAX_TEXT) return { path: rel, binary: true, size: st.size, tooLarge: true };

    const buf = fs.readFileSync(file);

    if (isBinary(buf)) return { path: rel, binary: true, size: st.size };

    return { path: rel, binary: false, size: st.size, mtime: st.mtimeMs, content: buf.toString('utf8') };
  }

  /** Raw download (also used to display images) */
  @Public()
  @Get('raw')
  async raw(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('path') rel: string,
    @Query('download') dl: string,
    @Res() res: Response,
  ) {
    await this.svc.require(currentUser, id, 'guest');

    const file = safeJoin(this.svc.dir(id), rel);

    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new NotFoundException('File not found');

    const ext = path.extname(file).toLowerCase();

    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");

    if (dl === '1' || !MIME[ext])
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(path.basename(file))}"`);

    fs.createReadStream(file).pipe(res);
  }

  /** Download the whole project (or a folder) as .tar.gz, without .git and .venv */
  @Public()
  @Get('archive')
  async archive(
    @CurrentUser() currentUser: AuthUser | undefined,
    @Param('id') id: string,
    @Query('path') rel = '',
    @Res() res: Response,
  ) {
    const access = await this.svc.require(currentUser, id, 'viewer');
    const dir = safeJoin(this.svc.dir(id), rel);
    const name = (rel ? path.basename(dir) : access.project.name).replace(/[^\w.-]+/g, '_') || 'project';

    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.tar.gz"`);

    const tar = spawn('tar', [
      '-czf',
      '-',
      '--exclude=.git',
      '--exclude=.venv',
      '--exclude=__pycache__',
      '-C',
      dir,
      '.',
    ]);

    tar.stdout.pipe(res);
    tar.on('error', () => res.end());
  }

  @Put('content')
  async write(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.svc.require(currentUser, id, 'editor');
    const rel = String(body.path || '');
    const file = safeJoin(this.svc.dir(id), rel);
    const content = String(body.content ?? '');

    if (Buffer.byteLength(content) > MAX_TEXT) throw new BadRequestException('File too large for the editor');

    const existed = fs.existsSync(file);

    if (existed && fs.statSync(file).isDirectory()) throw new BadRequestException('Path is a directory');

    await this.svc.checkQuota(
      access.project.ownerId,
      Buffer.byteLength(content) - (existed ? fs.statSync(file).size : 0),
    );

    // Optimistic concurrency: refuse if the file changed since the client loaded it
    if (existed && body.baseMtime && Math.abs(fs.statSync(file).mtimeMs - Number(body.baseMtime)) > 1 && !body.force) {
      throw new BadRequestException('CONFLICT: the file was changed by someone else. Reload or overwrite.');
    }

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);

    if (!existed) this.svc.record(id, currentUser, 'file.created', `created ${rel}`);

    return { ok: true, mtime: fs.statSync(file).mtimeMs };
  }

  @Post('mkdir')
  async mkdir(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const rel = String(body.path || '');

    rel
      .split('/')
      .filter(Boolean)
      .forEach((s) => assertName(s, 'folder name'));
    fs.mkdirSync(safeJoin(this.svc.dir(id), rel), { recursive: true });
    this.svc.record(id, currentUser, 'file.mkdir', `created folder ${rel}`);

    return { ok: true };
  }

  @Post('rename')
  async rename(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    await this.svc.require(currentUser, id, 'editor');

    const root = this.svc.dir(id);
    const from = safeJoin(root, String(body.from || ''));
    const to = safeJoin(root, String(body.to || ''));

    path.basename(to) && assertName(path.basename(to));

    if (from === root || !fs.existsSync(from)) throw new NotFoundException('Source not found');

    if (fs.existsSync(to)) throw new BadRequestException('Target already exists');

    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    this.svc.record(id, currentUser, 'file.renamed', `renamed ${body.from} → ${body.to}`);

    return { ok: true };
  }

  @Post('copy')
  async copy(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    const access = await this.svc.require(currentUser, id, 'editor');
    const root = this.svc.dir(id);
    const from = safeJoin(root, String(body.from || ''));
    const to = safeJoin(root, String(body.to || ''));

    if (!fs.existsSync(from)) throw new NotFoundException('Source not found');

    if (fs.existsSync(to)) throw new BadRequestException('Target already exists');

    await this.svc.checkQuota(access.project.ownerId, fs.statSync(from).size);
    fs.cpSync(from, to, { recursive: true });
    this.svc.record(id, currentUser, 'file.copied', `copied ${body.from} → ${body.to}`);

    return { ok: true };
  }

  @Delete()
  async remove(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Query('path') rel: string) {
    await this.svc.require(currentUser, id, 'editor');

    const root = this.svc.dir(id);
    const target = safeJoin(root, rel);

    if (target === root) throw new BadRequestException('Cannot delete the project root');

    if (!fs.existsSync(target)) throw new NotFoundException();

    fs.rmSync(target, { recursive: true, force: true });
    this.svc.record(id, currentUser, 'file.deleted', `deleted ${rel}`);

    return { ok: true };
  }

  /** Multipart upload. Field "paths" (JSON array) gives relative paths for folder uploads. */
  @Post('upload')
  @UseInterceptors(FilesInterceptor('files', 500, { limits: { fileSize: 512 * 1024 * 1024 } }))
  async upload(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @UploadedFiles() files: Express.Multer.File[],
    @Body() body: any,
  ) {
    const access = await this.svc.require(currentUser, id, 'editor');
    const saved: string[] = [];

    if (!files?.length) throw new BadRequestException('No files');

    const total = files.reduce((s, f) => s + f.size, 0);

    await this.svc.checkQuota(access.project.ownerId, total);

    let rels: string[] = [];

    try {
      rels = JSON.parse(body.paths || '[]');
    } catch {}

    const base = String(body.dir || '');
    const root = this.svc.dir(id);

    files.forEach((file, i) => {
      const rel = path.posix.join(base, rels[i] || file.originalname);
      const dest = safeJoin(root, rel);

      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, file.buffer);
      saved.push(rel);
    });
    this.svc.record(id, currentUser, 'file.uploaded', `uploaded ${saved.length} file(s)`, {
      files: saved.slice(0, 20),
    });

    return { saved };
  }
}
