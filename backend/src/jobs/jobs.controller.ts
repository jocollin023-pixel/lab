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
  constructor(
    private svc: JobsService,
    private projects: ProjectsService,
    private compute: ComputeService,
  ) {}

  @Get()
  async list(
    @CurrentUser() currentUser: AuthUser,
    @Query('projectId') projectId?: string,
    @Query('status') status?: string,
    @Query('all') all?: string,
  ) {
    const where: any = {};

    if (projectId) {
      await this.projects.require(currentUser, projectId, 'viewer');
      where.projectId = projectId;
    } else if (!(all === '1' && currentUser.role === 'admin')) {
      where.userId = currentUser.id;
    }

    if (status === 'active') where.status = In(['queued', 'running']);
    else if (status) where.status = status;

    const rows = await this.svc.jobs.find({
      where,
      relations: ['project', 'user'],
      order: { createdAt: 'DESC' },
      take: 200,
    });

    return rows.map((job) => ({
      ...job,
      project: { id: job.project.id, name: job.project.name },
      user: publicUser(job.user),
    }));
  }

  @Get('config')
  async config() {
    return {
      provider: this.compute.provider.name,
      partitions: await this.compute.provider.partitions().catch(() => []),
    };
  }

  @Post()
  submit(@CurrentUser() currentUser: AuthUser, @Body() body: any) {
    return this.svc.submit(currentUser, body);
  }

  @Get(':id')
  async get(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const job = await this.svc.get(currentUser, id);

    return {
      ...job,
      project: { id: job.project.id, name: job.project.name },
      user: publicUser(job.user),
      outputs: await this.svc.outputs(job),
    };
  }

  @Get(':id/logs')
  async logs(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Query('stream') stream = 'stdout',
    @Query('offset') offset = '0',
  ) {
    await this.svc.get(currentUser, id);

    const s = (['stdout', 'stderr', 'slurm'].includes(stream) ? stream : 'stdout') as any;

    return this.svc.readLog(id, s, Number(offset) || 0);
  }

  @Get(':id/logs/download')
  async downloadLog(
    @CurrentUser() currentUser: AuthUser,
    @Param('id') id: string,
    @Query('stream') stream = 'stdout',
    @Res() res: Response,
  ) {
    await this.svc.get(currentUser, id);

    const s = ['stdout', 'stderr', 'slurm'].includes(stream) ? stream : 'stdout';
    const file = path.join(this.svc.dir(id), `${s}.log`);

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="job-${id.slice(0, 8)}-${s}.log"`);

    if (!fs.existsSync(file)) return res.end('');

    fs.createReadStream(file).pipe(res);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    return this.svc.cancel(currentUser, id);
  }

  @Post(':id/rerun')
  async rerun(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const job = await this.svc.get(currentUser, id);

    return this.svc.submit(currentUser, {
      projectId: job.projectId,
      name: job.name,
      kind: job.kind,
      command: job.command,
      cpu: job.cpu,
      memoryMb: job.memoryMb,
      gpus: job.gpus,
      timeLimitMin: job.timeLimitMin,
      partition: job.partition,
    });
  }

  @Delete(':id')
  async remove(@CurrentUser() currentUser: AuthUser, @Param('id') id: string) {
    const job = await this.svc.get(currentUser, id);

    if (['queued', 'running'].includes(job.status)) await this.svc.cancel(currentUser, id);

    await this.svc.jobs.delete(id);
    fs.rmSync(this.svc.dir(id), { recursive: true, force: true });

    return { ok: true };
  }
}
