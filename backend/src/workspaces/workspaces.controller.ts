import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../common/auth';
import { WorkspacesService } from './workspaces.service';

@Controller('workspaces')
export class WorkspacesController {
  constructor(private svc: WorkspacesService) {}

  @Get()
  async list(@CurrentUser() currentUser: AuthUser, @Query('projectId') projectId?: string) {
    if (projectId) return this.svc.listForProject(currentUser, projectId);

    return this.svc.listForUser(currentUser.id);
  }

  @Post()
  start(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    return this.svc.start(currentUser, String(body.projectId), body);
  }

  @Post(':id/stop')
  @HttpCode(200)
  stop(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    return this.svc.stop(currentUser, id);
  }

  @Get(':id/logs')
  logs(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    return this.svc.logs(currentUser, id);
  }
}
