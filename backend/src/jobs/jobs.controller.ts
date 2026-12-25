import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { In } from 'typeorm';
import { AuthUser, CurrentUser } from '../common/auth';
import { ComputeService } from '../compute/compute.service';
import { ProjectsService } from '../projects/projects.service';
import { publicUser } from '../users/users.controller';
import { JobsService } from './jobs.service';

@Controller('jobs')
export class JobsController {
  constructor(private svc: JobsService, private projects: ProjectsService, private compute: ComputeService) {}

  @Get()
  async list(@CurrentUser() cu: AuthUser, @Query('projectId') projectId?: string, @Query('status') status?: string, @Query('all') all?: string) {
    const where: any = {};
    if (projectId) {
      await this.projects.require(cu, projectId, 'viewer');
      where.projectId = projectId;
    } else if (!(all === '1' && cu.role === 'admin')) {
      where.userId = cu.id;
    }
    if (status === 'active') where.status = In(['queued', 'running']);
    else if (status) where.status = status;
    const rows = await this.svc.jobs.find({ where, relations: ['project', 'user'], order: { createdAt: 'DESC' }, take: 200 });
    return rows.map((j) => ({ ...j, project: { id: j.project.id, name: j.project.name }, user: publicUser(j.user) }));
  }

  @Get('config')
  async config() {
    return { provider: this.compute.provider.name, partitions: await this.compute.provider.partitions().catch(() => []) };
  }

  @Post()
  submit(@CurrentUser() cu: AuthUser, @Body() body: any) {
    return this.svc.submit(cu, body);
  }

  @Get(':id')
  async get(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    const j = await this.svc.get(cu, id);
    return { ...j, project: { id: j.project.id, name: j.project.name }, user: publicUser(j.user), outputs: this.svc.outputs(j) };
  }

  @Get(':id/logs')
  async logs(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Query('stream') stream = 'stdout', @Query('offset') offset = '0') {
    await this.svc.get(cu, id);
    const s = (['stdout', 'stderr', 'slurm'].includes(stream) ? stream : 'stdout') as any;
    return this.svc.readLog(id, s, Number(offset) || 0);
  }

  @Get(':id/logs/download')
  async downloadLog(@CurrentUser() cu: AuthUser, @Param('id') id: string, @Query('stream') stream = 'stdout', @Res() res: Response) {
    await this.svc.get(cu, id);
    const s = ['stdout', 'stderr', 'slurm'].includes(stream) ? stream : 'stdout';
    const file = path.join(this.svc.dir(id), `${s}.log`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="job-${id.slice(0, 8)}-${s}.log"`);
    if (!fs.existsSync(file)) return res.end('');
    fs.createReadStream(file).pipe(res);
  }

  @Post(':id/cancel') @HttpCode(200)
  cancel(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    return this.svc.cancel(cu, id);
  }

  @Post(':id/rerun')
  async rerun(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    const j = await this.svc.get(cu, id);
    return this.svc.submit(cu, { projectId: j.projectId, name: j.name, kind: j.kind, command: j.command, cpu: j.cpu, memoryMb: j.memoryMb, gpus: j.gpus, timeLimitMin: j.timeLimitMin, partition: j.partition });
  }

  @Delete(':id')
  async remove(@CurrentUser() cu: AuthUser, @Param('id') id: string) {
    const j = await this.svc.get(cu, id);
    if (['queued', 'running'].includes(j.status)) await this.svc.cancel(cu, id);
    await this.svc.jobs.delete(id);
    fs.rmSync(this.svc.dir(id), { recursive: true, force: true });
    return { ok: true };
  }
}
