import { BadRequestException, Body, Controller, Get, Param, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthUser, CurrentUser } from '../common/auth';
import { AuditService, NotificationsService } from '../core/core.services';
import { config } from '../config';
import { RegistryService } from './registry.service';

@Controller('registry')
export class RegistryController {
  constructor(private svc: RegistryService, private audit: AuditService, private notify: NotificationsService) {}

  @Get('status')
  status(@CurrentUser() cu: AuthUser) {
    return this.svc.status(cu.id);
  }

  @Get('repositories')
  repositories(@CurrentUser() cu: AuthUser) {
    return this.svc.repositories(cu.id);
  }

  @Get('packages')
  packages(@CurrentUser() cu: AuthUser, @Query('repo') repo = 'pypi', @Query('q') q = '', @Query('ecosystem') eco = 'python', @Query('page') page = '1') {
    if (eco === 'node') return this.svc.searchNode(repo, cu.id, q);
    return this.svc.listPython(repo, cu.id, q, Math.max(1, Number(page) || 1));
  }

  /**
   * Candidates while typing a package name: for Python, names or versions after "==" (see RegistryService.suggestPython);
   * for Node.js (packages page search), names with their latest version.
   */
  @Get('suggest')
  suggest(@CurrentUser() cu: AuthUser, @Query('q') q = '', @Query('repo') repo?: string, @Query('ecosystem') eco = 'python') {
    if (eco === 'node') return this.svc.suggestNode(repo || 'npm', cu.id, String(q));
    return this.svc.suggestPython(repo || config.hub.defaultPythonRepo, cu.id, String(q));
  }

  @Get('packages/:repo/:name')
  pkg(@CurrentUser() cu: AuthUser, @Param('repo') repo: string, @Param('name') name: string, @Query('ecosystem') eco = 'python') {
    if (eco === 'node') return this.svc.nodePackage(repo, name, cu.id);
    return this.svc.pythonPackage(repo, name, cu.id);
  }

  @Post('upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1024 * 1024 * 1024 } }))
  async upload(@CurrentUser() cu: AuthUser, @UploadedFile() file: Express.Multer.File, @Body() body: any) {
    if (!file) throw new BadRequestException('No file');
    const r = await this.svc.uploadPython(cu.id, String(body.repo || 'pypi'), file);
    this.audit.record(cu, 'registry.upload', `${r.name}==${r.version}`, { repo: body.repo });
    await this.notify.notify(cu.id, { type: 'package.published', title: `Published ${r.name} ${r.version}`, link: `/packages/${body.repo || 'pypi'}/${r.name}` });
    return r;
  }
}
