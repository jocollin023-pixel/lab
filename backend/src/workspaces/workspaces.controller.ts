import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/auth';
import { WorkspacesService } from './workspaces.service';

@Controller('workspaces')
export class WorkspacesController {
  constructor(private svc: WorkspacesService) {}

  @Get()
  async list(@CurrentUser() cu: AuthUser, @Query('projectId') projectId?: string) {
    if (projectId) return this.svc.listForProject(cu, projectId);
    return this.svc.listForUser(cu.id);
  }

  @Post()
  start(@CurrentUser() cu: AuthUser, @Body() body: any) {
    return this.svc.start(cu, String(body.projectId), body);
  }

  @Post(':id/stop') @HttpCode(200)
  stop(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    return this.svc.stop(cu, id);
  }

  @Get(':id/logs')
  logs(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    return this.svc.logs(cu, id);
  }
}
