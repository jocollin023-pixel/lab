import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { ResourcesService } from './resources.service';

/** A user's grade, limits and usage, and their requests for a higher grade */
@Controller('me')
export class MyResourcesController {
  constructor(private svc: ResourcesService) {}

  @Get('resources')
  overview(@CurrentUser() cu: AuthUser) {
    return this.svc.overview(cu.id);
  }

  @Post('grade-requests')
  request(@CurrentUser() cu: AuthUser, @Body() body: any) {
    return this.svc.requestUpgrade(cu, body);
  }

  @Delete('grade-requests/:id')
  cancel(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    return this.svc.cancel(cu, id);
  }
}

/** Administrators: decide grade requests, move users between grades */
@Controller('admin')
@Roles('admin')
export class AdminGradesController {
  constructor(private svc: ResourcesService) {}

  @Get('grade-requests')
  async list(@Query('status') status?: string) {
    const rows = await this.svc.listRequests(status || 'pending');
    return rows.map(({ user, ...r }) => ({ ...r, user: user ? { id: user.id, username: user.username, displayName: user.displayName, grade: user.grade } : null }));
  }

  @Post('grade-requests/:id/approve') @HttpCode(200)
  approve(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.decide(cu, id, true, body?.note);
  }

  @Post('grade-requests/:id/reject') @HttpCode(200)
  reject(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.decide(cu, id, false, body?.note);
  }

  @Put('users/:id/grade')
  setGrade(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.setGrade(cu, id, String(body?.grade || ''));
  }
}
