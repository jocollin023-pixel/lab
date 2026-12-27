import { CollabGateway } from './collab/collab.gateway';
import { ChatController, ChatService } from './collab/chat';
import { NotebookKernelsController, NotebookKernelsService } from './collab/notebook-kernels';
import { AdminGradesController, MyResourcesController } from './resources/resources.controller';
import { ResourcesService } from './resources/resources.service';
import { Controller, Get, Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminController, DashboardController } from './admin/admin.controller';
import { AuthService, GlobalAuthGuard, Public } from './common/auth';
import { EventBus } from './common/events';
import { CompletionService } from './compute/completion.service';
import { ComputeService } from './compute/compute.service';
import { config } from './config';
import { AuditService, NotificationsService, SettingsService } from './core/core.services';
import { RealtimeGateway } from './core/realtime.gateway';
import { ALL_ENTITIES } from './entities';
import { ExecutionController } from './execution/execution.controller';
import { RunsService } from './execution/runs.service';
import { TerminalGateway } from './execution/terminal.gateway';
import { ForumController } from './forum/forum.controller';
import { GitController, GitImportController } from './git/git.controller';
import { GitService } from './git/git.service';
import { JobsController } from './jobs/jobs.controller';
import { JobsService } from './jobs/jobs.service';
import { FilesController } from './projects/files.controller';
import { InvitationsController, ProjectsController } from './projects/projects.controller';
import { ProjectsService } from './projects/projects.service';
import { RegistryController } from './registry/registry.controller';
import { RegistryService } from './registry/registry.service';
import { AuthController, UsersController } from './users/users.controller';
import { WorkspacesController } from './workspaces/workspaces.controller';
import { WorkspacesService } from './workspaces/workspaces.service';

@Controller('health')
class HealthController {
  @Public()
  @Get()
  health() {
    return { ok: true, time: new Date().toISOString(), provider: config.compute.provider };
  }
}

const db = config.db.url
  ? { url: config.db.url }
  : {
      host: config.db.host,
      port: config.db.port,
      username: config.db.user,
      password: config.db.password,
      database: config.db.name,
    };

@Global()
@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      ...db,
      entities: ALL_ENTITIES,
      synchronize: config.db.sync,
      logging: ['error'],
    }),
    TypeOrmModule.forFeature(ALL_ENTITIES),
  ],
  controllers: [
    HealthController,
    AuthController,
    UsersController,
    ProjectsController,
    InvitationsController,
    FilesController,
    GitController,
    GitImportController,
    WorkspacesController,
    ExecutionController,
    JobsController,
    RegistryController,
    ForumController,
    AdminController,
    DashboardController,
    NotebookKernelsController,
    ChatController,
    MyResourcesController,
    AdminGradesController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: GlobalAuthGuard },
    AuthService,
    EventBus,
    SettingsService,
    AuditService,
    NotificationsService,
    RealtimeGateway,
    GitService,
    ProjectsService,
    RegistryService,
    ComputeService,
    CompletionService,
    JobsService,
    WorkspacesService,
    RunsService,
    TerminalGateway,
    CollabGateway,
    NotebookKernelsService,
    ResourcesService,
    ChatService,
  ],
})
export class AppModule {}
