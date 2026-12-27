import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

/* ------------------------------------------------------------------ Users */

export type PlatformRole = 'admin' | 'user' | 'guest';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ length: 64 }) username: string;
  @Index({ unique: true }) @Column({ length: 255 }) email: string;
  @Column({ select: false }) passwordHash: string;
  @Column({ length: 128, default: '' }) displayName: string;
  @Column({ type: 'text', default: '' }) bio: string;
  @Column({ length: 16, default: 'user' }) role: PlatformRole;
  @Column({ length: 16, default: 'active' }) status: 'active' | 'suspended';
  @Column({ type: 'text', nullable: true, select: false }) hubTokenEnc: string | null;
  @Column({ default: 0 }) reputation: number;
  /** when the profile picture was last uploaded (null: initials); also its cache-busting version */
  @Column({ type: 'timestamptz', nullable: true }) avatarAt: Date | null;
  /** Resource grade (basic | standard | advanced): the limits come from the admin's grade settings */
  @Column({ length: 16, default: 'basic' }) grade: string;
  @Column({ type: 'timestamptz', nullable: true }) lastLoginAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('user_settings')
export class UserSetting {
  @PrimaryColumn('uuid') userId: string;
  @Column({ type: 'jsonb', default: {} }) data: Record<string, any>;
}

@Entity('resource_quotas')
export class ResourceQuota {
  @PrimaryColumn('uuid') userId: string;
  @Column({ type: 'real', default: 2 }) cpu: number;
  @Column({ default: 4096 }) memoryMb: number;
  @Column({ default: 10240 }) storageMb: number;
  @Column({ default: 0 }) gpus: number;
  @Column({ default: 4 }) maxConcurrentJobs: number;
  @Column({ default: 2 }) maxWorkspaces: number;
  @Column({ default: 480 }) workspaceTimeLimitMin: number;
  @Column({ default: 1440 }) jobTimeLimitMin: number;
}

/** A user's request to move to a higher resource grade, decided by an administrator */
@Entity('grade_requests')
export class GradeRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'userId' }) user: User;
  @Column({ length: 16 }) fromGrade: string;
  @Column({ length: 16 }) toGrade: string;
  @Column({ type: 'text', default: '' }) reason: string;
  @Index() @Column({ length: 16, default: 'pending' }) status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  @Column({ type: 'text', default: '' }) adminNote: string;
  @Column({ type: 'uuid', nullable: true }) decidedById: string | null;
  @Column({ type: 'timestamptz', nullable: true }) decidedAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/** Platform-wide settings (key/value). language, registrationOpen, defaultQuota, announcement ... */
@Entity('system_settings')
export class SystemSetting {
  @PrimaryColumn({ length: 64 }) key: string;
  @Column({ type: 'jsonb' }) value: any;
}

/* --------------------------------------------------------------- Projects */

export type ProjectRole = 'owner' | 'admin' | 'editor' | 'viewer' | 'guest';

@Entity('projects')
export class Project {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ length: 128 }) name: string;
  @Column({ type: 'text', default: '' }) description: string;
  @Index() @Column('uuid') ownerId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'ownerId' }) owner: User;
  @Column({ length: 16, default: 'private' }) visibility: 'private' | 'public';
  @Column({ default: false }) archived: boolean;
  @Column({ type: 'uuid', nullable: true }) forkedFromId: string | null;
  @Column({ default: true }) gitEnabled: boolean;
  @Column({ length: 64, default: 'main' }) defaultBranch: string;
  /** Git stores notebooks without outputs (git/nbstrip.ts) */
  @Column({ default: true }) stripNotebookOutputs: boolean;
  /** Python version ("3.11") of the project's environment; null: the platform default (compute/pythons.ts) */
  @Column({ type: 'varchar', length: 16, nullable: true }) pythonVersion: string | null;
  /** Requested resources for workspaces / jobs: { cpu, memoryMb, gpus } */
  @Column({ type: 'jsonb', default: {} }) resources: { cpu?: number; memoryMb?: number; gpus?: number };
  @Column({ type: 'text', array: true, default: '{}' }) tags: string[];
  @Column({ default: 0 }) forkCount: number;
  @Column({ default: 0 }) starCount: number;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('project_members')
@Unique(['projectId', 'userId'])
export class ProjectMember {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @Index() @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'userId' }) user: User;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'projectId' }) project: Project;
  @Column({ length: 16 }) role: ProjectRole;
  /** Notebook editing and kernel execution are controlled separately */
  @Column({ default: true }) canExecute: boolean;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('project_invitations')
export class ProjectInvitation {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'projectId' }) project: Project;
  /** Direct invitation (invitedUserId set) or a shareable link (token set, invitedUserId null) */
  @Column({ type: 'uuid', nullable: true }) invitedUserId: string | null;
  @Index({ unique: true }) @Column({ type: 'varchar', length: 64, nullable: true }) token: string | null;
  @Column({ length: 16 }) role: ProjectRole;
  @Column('uuid') invitedById: string;
  @Column({ length: 16, default: 'pending' }) status: 'pending' | 'accepted' | 'declined' | 'revoked';
  @Column({ type: 'timestamptz', nullable: true }) expiresAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('project_activity')
@Index(['projectId', 'createdAt'])
export class ProjectActivity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @Column({ type: 'uuid', nullable: true }) userId: string | null;
  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true }) @JoinColumn({ name: 'userId' }) user: User | null;
  @Column({ length: 48 }) type: string;
  @Column({ type: 'text' }) message: string;
  @Column({ type: 'jsonb', default: {} }) meta: Record<string, any>;
  @Index() @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('project_stars')
@Unique(['projectId', 'userId'])
export class ProjectStar {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') projectId: string;
  @Column('uuid') userId: string;
}

/* -------------------------------------------------------------- Notebooks */

@Entity('notebook_comments')
export class NotebookComment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @Column({ length: 1024 }) path: string;
  @Column({ type: 'int', nullable: true }) cellIndex: number | null;
  @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'userId' }) user: User;
  @Column({ type: 'text' }) body: string;
  @Column({ default: false }) resolved: boolean;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ------------------------------------------------------------- Workspaces */

export type WorkspaceStatus = 'starting' | 'running' | 'stopping' | 'stopped' | 'error';

@Entity('workspaces')
@Index(['status'])
export class Workspace {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'projectId' }) project: Project;
  @Index() @Column('uuid') userId: string;
  @Column({ length: 16, default: 'jupyter' }) kind: string;
  @Column({ length: 16, default: 'stopped' }) status: WorkspaceStatus;
  @Column({ length: 16, default: 'local' }) provider: string;
  /** pid (local) or Slurm job id */
  @Column({ type: 'varchar', length: 64, nullable: true }) externalId: string | null;
  @Column({ type: 'varchar', length: 255, nullable: true }) host: string | null;
  @Column({ type: 'int', nullable: true }) port: number | null;
  @Column({ type: 'varchar', length: 128, nullable: true, select: false }) token: string | null;
  @Column({ type: 'real', default: 1 }) cpu: number;
  @Column({ default: 2048 }) memoryMb: number;
  @Column({ default: 0 }) gpus: number;
  /** GPUs given to this kernel server on the local host (device indexes, comma-separated) */
  @Column({ length: 64, default: '' }) gpuIds: string;
  @Column({ type: 'text', default: '' }) message: string;
  @Column({ type: 'timestamptz', nullable: true }) startedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) stoppedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) lastActivityAt: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

@Entity('workspace_events')
export class WorkspaceEvent {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') workspaceId: string;
  @Column({ length: 32 }) type: string;
  @Column({ type: 'text', default: '' }) message: string;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ------------------------------------------------------------------- Jobs */

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timeout';

@Entity('jobs')
@Index(['status'])
@Index(['userId', 'createdAt'])
export class Job {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'projectId' }) project: Project;
  @Index() @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'userId' }) user: User;
  @Column({ length: 128 }) name: string;
  /** 'python' runs a script with arguments; 'shell' runs a shell command */
  @Column({ length: 16, default: 'python' }) kind: 'python' | 'shell';
  @Column({ type: 'text' }) command: string;
  @Column({ length: 16, default: 'queued' }) status: JobStatus;
  @Column({ length: 16, default: 'local' }) provider: string;
  @Column({ type: 'varchar', length: 64, nullable: true }) externalId: string | null;
  @Column({ type: 'varchar', length: 64, nullable: true }) partition: string | null;
  @Column({ type: 'real', default: 1 }) cpu: number;
  @Column({ default: 1024 }) memoryMb: number;
  @Column({ default: 0 }) gpus: number;
  /** GPUs given to this job on the local host (device indexes, comma-separated) */
  @Column({ length: 64, default: '' }) gpuIds: string;
  @Column({ default: 60 }) timeLimitMin: number;
  @Column({ type: 'int', nullable: true }) exitCode: number | null;
  @Column({ type: 'text', default: '' }) message: string;
  @Column({ type: 'varchar', length: 255, nullable: true }) node: string | null;
  @Index() @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @Column({ type: 'timestamptz', nullable: true }) startedAt: Date | null;
  @Column({ type: 'timestamptz', nullable: true }) finishedAt: Date | null;
}

@Entity('compute_nodes')
export class ComputeNode {
  @PrimaryColumn({ length: 128 }) name: string;
  @Column({ default: 0 }) cpus: number;
  @Column({ default: 0 }) memoryMb: number;
  @Column({ length: 32, default: 'unknown' }) state: string;
  @Column({ type: 'text', default: '' }) partitions: string;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

/* ---------------------------------------------------------- Pull requests */

@Entity('pull_requests')
@Index(['projectId', 'number'])
export class PullRequest {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') projectId: string;
  @Column({ default: 0 }) number: number;
  @Column({ length: 200 }) title: string;
  @Column({ type: 'text', default: '' }) description: string;
  @Column({ length: 128 }) sourceBranch: string;
  @Column({ length: 128 }) targetBranch: string;
  /** Pull request from a fork: the fork's project id */
  @Column({ type: 'uuid', nullable: true }) sourceProjectId: string | null;
  @Column('uuid') authorId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'authorId' }) author: User;
  @Column({ length: 16, default: 'open' }) status: 'open' | 'merged' | 'closed';
  @Column({ type: 'uuid', nullable: true }) mergedById: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('pull_request_comments')
export class PullRequestComment {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') pullRequestId: string;
  @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'userId' }) user: User;
  @Column({ type: 'text' }) body: string;
  /** Review verdict: comment | approve | request_changes */
  @Column({ length: 24, default: 'comment' }) kind: string;
  @Column({ type: 'varchar', length: 1024, nullable: true }) path: string | null;
  @Column({ type: 'int', nullable: true }) line: number | null;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ------------------------------------------------------------------ Forum */

@Entity('forum_categories')
export class ForumCategory {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ length: 64 }) slug: string;
  @Column({ length: 128 }) nameEn: string;
  @Column({ length: 128 }) nameRu: string;
  @Column({ type: 'text', default: '' }) descriptionEn: string;
  @Column({ type: 'text', default: '' }) descriptionRu: string;
  @Column({ default: 0 }) position: number;
}

@Entity('forum_tags')
export class ForumTag {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index({ unique: true }) @Column({ length: 48 }) name: string;
}

@Entity('forum_posts')
@Index(['deleted', 'lastActivityAt'])
export class ForumPost {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') categoryId: string;
  @ManyToOne(() => ForumCategory, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'categoryId' }) category: ForumCategory;
  @Index() @Column('uuid') authorId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'authorId' }) author: User;
  @Column({ length: 200 }) title: string;
  @Column({ type: 'text' }) body: string;
  @Column({ default: true }) isQuestion: boolean;
  @Column({ default: 0 }) score: number;
  @Column({ default: 0 }) replyCount: number;
  @Column({ default: 0 }) viewCount: number;
  @Column({ type: 'uuid', nullable: true }) acceptedReplyId: string | null;
  /** Shared public project (and optional notebook path within it) */
  @Column({ type: 'uuid', nullable: true }) projectId: string | null;
  @Column({ type: 'varchar', length: 1024, nullable: true }) notebookPath: string | null;
  @Column({ default: false }) pinned: boolean;
  @Column({ default: false }) locked: boolean;
  @Column({ default: false }) deleted: boolean;
  @ManyToMany(() => ForumTag) @JoinTable({ name: 'post_tags' }) tags: ForumTag[];
  @Index() @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
  @Column({ type: 'timestamptz', default: () => 'now()' }) lastActivityAt: Date;
}

@Entity('forum_replies')
@Index(['postId', 'createdAt'])
export class ForumReply {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') postId: string;
  @ManyToOne(() => ForumPost, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'postId' }) post: ForumPost;
  @Column('uuid') authorId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'authorId' }) author: User;
  @Column({ type: 'text' }) body: string;
  @Column({ default: 0 }) score: number;
  @Column({ default: false }) deleted: boolean;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updatedAt: Date;
}

@Entity('votes')
@Index(['targetType', 'targetId'])
@Unique(['userId', 'targetType', 'targetId'])
export class Vote {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') userId: string;
  @Column({ length: 16 }) targetType: 'post' | 'reply';
  @Column('uuid') targetId: string;
  @Column({ type: 'smallint' }) value: number;
}

@Entity('reports')
@Index(['status', 'createdAt'])
export class Report {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') reporterId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'reporterId' }) reporter: User;
  @Column({ length: 16 }) targetType: 'post' | 'reply';
  @Column('uuid') targetId: string;
  @Column({ type: 'text' }) reason: string;
  @Column({ length: 16, default: 'open' }) status: 'open' | 'resolved' | 'dismissed';
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ---------------------------------------------------------- Notifications */

@Entity('notifications')
@Index(['userId', 'read', 'createdAt'])
export class Notification {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column('uuid') userId: string;
  @Column({ length: 48 }) type: string;
  @Column({ length: 255 }) title: string;
  @Column({ type: 'text', default: '' }) body: string;
  @Column({ type: 'varchar', length: 512, nullable: true }) link: string | null;
  @Column({ default: false }) read: boolean;
  @Index() @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/* ------------------------------------------------------------------ Audit */

@Entity('audit_logs')
export class AuditLog {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ type: 'uuid', nullable: true }) userId: string | null;
  @Column({ type: 'varchar', length: 64, nullable: true }) username: string | null;
  @Index() @Column({ length: 64 }) action: string;
  @Column({ type: 'text', default: '' }) target: string;
  @Column({ type: 'jsonb', default: {} }) meta: Record<string, any>;
  @Column({ type: 'varchar', length: 64, nullable: true }) ip: string | null;
  @Index() @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

/** Project chat: messages between the people working on a project */
@Entity('chat_messages')
@Index(['projectId', 'createdAt'])
export class ChatMessage {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') projectId: string;
  @ManyToOne(() => Project, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'projectId' }) project: Project;
  @Column('uuid') userId: string;
  @ManyToOne(() => User, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'userId' }) user: User;
  @Column({ type: 'text' }) body: string;
  /** the file the author had open, shown as context ("in analysis.ipynb") */
  @Column({ type: 'varchar', length: 512, nullable: true }) file: string | null;
  @Column({ type: 'timestamptz', nullable: true }) editedAt: Date | null;
  @Column({ default: false }) deleted: boolean;
  @CreateDateColumn({ type: 'timestamptz' }) createdAt: Date;
}

export const ALL_ENTITIES = [
  User,
  UserSetting,
  ResourceQuota,
  GradeRequest,
  SystemSetting,
  Project,
  ProjectMember,
  ProjectInvitation,
  ProjectActivity,
  ProjectStar,
  NotebookComment,
  Workspace,
  WorkspaceEvent,
  Job,
  ComputeNode,
  PullRequest,
  PullRequestComment,
  ForumCategory,
  ForumTag,
  ForumPost,
  ForumReply,
  Vote,
  Report,
  Notification,
  AuditLog,
  ChatMessage,
];
