import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { AuthUser, CurrentUser, Roles } from '../common/auth';
import { ResourcesService } from './resources.service';

/** A user's grade, limits and usage, and their requests for a higher grade */
@Controller('me')
export class MyResourcesController {
  constructor(private svc: ResourcesService) {}

  @Get('resources')
  overview(@CurrentUser() currentUser: AuthUser) {
    return this.svc.overview(currentUser.id);
  }

  @Post('grade-requests')
  request(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    return this.svc.requestUpgrade(currentUser, body);
  }

  @Delete('grade-requests/:id')
  cancel(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    return this.svc.cancel(currentUser, id);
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

    return rows.map(({ user, ...r }) => ({
      ...r,
      user: user ? { id: user.id, username: user.username, displayName: user.displayName, grade: user.grade } : null,
    }));
  }

  @Post('grade-requests/:id/approve')
  @HttpCode(200)
  approve(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.decide(currentUser, id, true, body?.note);
  }

  @Post('grade-requests/:id/reject')
  @HttpCode(200)
  reject(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.decide(currentUser, id, false, body?.note);
  }

  @Put('users/:id/grade')
  setGrade(@CurrentUser() currentUser: AuthUser, @Param('id') id: string, @Body() body: any) {
    return this.svc.setGrade(currentUser, id, String(body?.grade || ''));
  }
}
