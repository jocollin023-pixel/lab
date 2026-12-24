# Collaborative Cloud Python Development and Scientific Computing Platform

## 1. Project Overview

The project is a self-hosted, browser-based Python development platform designed for software developers, data scientists, AI engineers, researchers, and scientific computing professionals.

The platform provides a unified environment where users can create projects, write and execute Python code, work with Jupyter notebooks, manage Git repositories, install packages from a private Python package registry, collaborate with other users, and participate in technical discussions.

It will support both single-node deployments and multi-node HPC clusters, allowing administrators to deploy the platform on a standalone Linux server or scale it across multiple compute nodes using Slurm.

The primary goal is to combine the most useful capabilities of platforms such as Google Colab, Deepnote, CoCalc, GitHub, Replit, and Kaggle into one integrated ecosystem.

Unlike traditional notebook hosting platforms, this system will support complete Python development workflows, including standalone scripts, interactive notebooks, terminal access, batch execution, project version control, and scientific simulations.

## 2. Main Objectives

- Provide browser-based Python development without requiring users to configure local development environments.
- Support both standalone Python scripts and Jupyter notebooks.
- Provide flexible computing resources through single-node and multi-node cluster deployments.
- Integrate Git repositories and version control into project management.
- Allow users to share, collaborate on, and fork projects and notebooks.
- Provide a private Python package registry with authentication and package access management.
- Build a technical community where users can publish questions, share knowledge, and discuss technologies.
- Provide administrators with centralized user, resource, package, and infrastructure management.
- Support scientific computing, data science, machine learning, and general software development workloads.

## 3. Core Platform Modules

### 3.1 User Dashboard

Provide a centralized dashboard where users can manage their development activities.

Features:
- User registration, login, and account management.
- Overview of recent projects and notebooks.
- Recently accessed workspaces.
- Active and completed computation jobs.
- Storage and resource usage.
- Notifications and collaboration invitations.
- Recently installed packages.
- Community activity and discussions.
- Quick access to create projects and launch workspaces.

### 3.2 Project Management

Projects are the central organizational unit of the platform.

A project can contain Python scripts, Jupyter notebooks, configuration files, datasets, documentation, and other development resources.

Features:
- Create, edit, rename, archive, and delete projects.
- Organize files and directories.
- Upload and download project files.
- Create Python scripts and notebooks.
- Manage project dependencies.
- Associate Git repositories with projects.
- Configure project-level resource requirements.
- Manage project members and permissions.
- Share projects with other users.
- Publish projects publicly or keep them private.
- Fork public projects.
- Maintain project activity history.

Project permission roles:

- Owner: Full project control.
- Admin: Manage project settings and members.
- Editor: Modify project files and notebooks.
- Viewer: Read permitted project content.
- Guest: Access explicitly shared resources.

### 3.3 Cloud Development Workspace

Provide a browser-based development environment for writing, editing, and executing Python code.

The workspace should support multiple development modes.

**Python Code Editor**
- Edit and manage `.py` files.
- Syntax highlighting and code completion.
- Multiple open files and tabs.
- Run individual Python scripts.
- Debugging and breakpoint support.
- Display standard output and error messages.
- File and directory management.

**JupyterLab and Notebook Support**
- Launch full JupyterLab sessions.
- Create and edit `.ipynb` notebooks.
- Execute code cells interactively.
- Display charts, images, tables, and scientific visualizations.
- Manage Python kernels.
- Support notebook sharing and collaboration.
- Export notebooks to HTML and PDF.
- Maintain notebook version history.

**Integrated Terminal**
- Provide Linux terminal access.
- Execute shell commands.
- Run Python scripts directly.
- Install and manage packages.
- Create and manage virtual environments.
- Execute Git commands.
- Submit and monitor batch computation jobs.

**Python Execution**
Support two primary execution modes:

1. Interactive execution: Run scripts and commands inside a user's active workspace.
2. Scheduled execution: Submit long-running Python scripts and scientific computations as independent jobs.

Long-running batch jobs should be able to continue after a user closes their browser or stops their interactive workspace.

### 3.4 Compute Resource Management

The platform must support two deployment configurations using a common compute management architecture.

**Single-Node Deployment**

A standalone Linux server provides the platform services and executes user workspaces.

Features:
- Local Python process execution.
- Linux resource isolation using cgroups.
- Configurable CPU and memory limits.
- Per-user storage quotas.
- Workspace lifecycle management.
- Interactive and batch execution.

Slurm is optional in this deployment mode.

**Multi-Node HPC Deployment**

A centralized control layer manages multiple compute nodes.

Features:
- Slurm-based resource scheduling.
- Multiple compute nodes.
- CPU and memory allocation.
- Configurable partitions and queues.
- Interactive workspace scheduling.
- Batch computation submission.
- Job monitoring and cancellation.
- Resource usage monitoring.
- Shared project and user storage.

The platform should use a common Compute Provider interface, with separate Local and Slurm implementations. This allows the application to support both deployment configurations without maintaining separate application architectures.

### 3.5 Git Repository Integration

Provide Git-based version control integrated with project management.

Each project can have an associated Git repository.

Features:
- Initialize Git repositories.
- Commit changes with descriptive messages.
- View commit history.
- Compare file changes using diffs.
- Restore previous versions.
- Create and manage branches.
- Push and pull changes.
- Clone repositories.
- Fork public repositories.
- Merge branches.
- Support pull requests and code reviews.
- Display repository activity.

The platform should use Git as its underlying version-control engine rather than implementing a custom version-control system.

Git repositories should remain separate from running workspaces. Users must be able to stop or delete a workspace without losing their project files or Git history.

### 3.6 Project and Notebook Collaboration

Users should be able to collaborate on projects and notebooks.

**Project Sharing**
- Invite users through username or email.
- Configure project-level permissions.
- Share private projects with selected users.
- Publish public projects.
- Create shareable links.
- Allow authorized users to fork projects.
- Track contributors and project activity.

**Notebook Sharing**
- Private notebook access.
- Read-only notebook sharing.
- Collaborative notebook editing.
- Notebook comments.
- Notebook version history.
- Notebook duplication and export.

For real-time notebook collaboration, integrate JupyterLab's collaboration capabilities using its Yjs-based infrastructure.

Notebook editing permissions and Python kernel execution permissions should be controlled separately.

### 3.7 Private Python Package Registry

Integrate the existing private Python package server(refer py-node-hub folder) as a native platform service.

Users should be able to browse, install, and manage Python packages directly from their development workspaces.

Features:
- Private package hosting.
- Package upload and publishing.
- Package browsing and search.
- Package documentation and metadata.
- Package version management.
- User authentication and API token support.
- Package-level access permissions.
- Installation instructions.

**Project Dependency Management**

Each project should be able to maintain dependency configuration using files such as:

- `requirements.txt`
- `pyproject.toml`
- `setup.cfg`

When opening a project, the platform can offer to create or synchronize its Python environment using the project's dependency configuration.

### 3.8 Technical Community Forum

Provide an integrated technical forum where users can discuss programming, scientific computing, and other technologies.

**Discussion Categories**

- Python Development.
- AI and Machine Learning.
- Data Science.
- HPC and Cluster Computing.
- Scientific Computing.
- DevOps and Infrastructure.
- General Technical Discussion.

**Forum Features**
- Create discussion posts.
- Reply to discussions.
- Edit and delete permitted posts.
- Upvote and downvote.
- Accept answers for technical questions.
- Category and tag management.
- Full-text search.
- Markdown formatting.
- Code syntax highlighting.
- File and image attachments.
- User mentions.
- Notifications.
- User reputation points.
- Reporting and moderation.

**Project Integration**

Users should be able to share a public project or selected notebook in a forum discussion.

This allows researchers and developers to share reproducible examples, ask questions about their code, and discuss technical results.

Private project content must never be exposed through a public forum post without explicit authorization.

### 3.9 Job Management

Provide a centralized interface for managing Python and scientific computation jobs.

Features:
- Submit Python scripts.
- Submit Slurm jobs.
- Configure CPU and memory requirements.
- Configure execution time limits.
- View job status.
- Monitor execution logs.
- View standard output and error output.
- Cancel running jobs.
- Download generated results.
- Track historical jobs and resource consumption.

Interactive workspace runtime limits and batch job runtime limits should be configurable independently.

### 3.10 Notifications and Activity Management

Provide centralized notifications for important platform events.

Examples:
- Project invitations.
- Notebook sharing.
- New forum replies.
- Mentions and comments.
- Git repository updates.
- Pull request activity.
- Job completion or failure.
- Package publication.
- Administrative announcements.

Support in-platform notifications and optionally email notifications.

## 4. User Roles

The platform should support role-based access control.

**Administrator**
- Manage users and accounts.
- Configure system settings.
- Manage compute infrastructure.
- Configure resource quotas.
- Manage package registry access.
- Moderate community content.
- View platform-wide monitoring and audit logs.

**Developer / Researcher**
- Create and manage projects.
- Launch development workspaces.
- Execute Python scripts and notebooks.
- Manage Git repositories.
- Install packages.
- Share projects and notebooks.
- Participate in the forum.

**Collaborator**
- Access shared projects.
- Edit authorized files.
- Collaborate on notebooks.
- Contribute to Git repositories according to permissions.

**Guest**
- View public projects.
- Access public notebooks.
- Read public forum discussions.
- Participate in permitted community activities.

## 5. Technical Architecture

### Frontend
- Next.js and TypeScript.js
- Modern responsive UI.
- REST API integration.
- WebSocket communication.
- JupyterLab integration.

### Backend
- Node.js.
- NestJS.
- REST APIs.
- WebSocket services.
- Authentication and authorization.
- Project and workspace management.
- Git service integration.
- Compute provider abstraction.

### Database and Supporting Services
- PostgreSQL: Users, projects, permissions, repositories metadata, forum content, jobs, and activity records.
- Redis: Caching, background coordination, and real-time event support.
- Shared storage: User files, project files, notebooks, and datasets.
- Private Python package server: Existing package hosting infrastructure.
- Git: Repository and version-control infrastructure.

### Workspace and Computing
- Ubuntu Linux.
- JupyterHub.
- JupyterLab.
- Python environments.
- Local execution provider.
- Slurm execution provider.
- Linux cgroups.
- Shared filesystem for multi-node deployments.

### Infrastructure
- Nginx reverse proxy.
- HTTPS.
- Centralized authentication.
- Monitoring and logging.
- Backup and recovery mechanisms.

## 6. Suggested Backend Modules

Organize the backend into independent functional modules:

- Authentication Module
- User Management Module
- Project Management Module
- Project Sharing Module
- Workspace Management Module
- Compute Provider Module
- Jupyter Integration Module
- Python Execution Module
- Git Repository Module
- Package Registry Module
- Job Management Module
- Forum Module
- Notification Module
- Resource Monitoring Module
- Administration Module
- Audit Logging Module

Each module should have clear responsibilities and communicate through well-defined interfaces.

## 7. Suggested Database Entities

**User Management**
- users
- roles
- user_roles
- user_settings

**Projects**
- projects
- project_members
- project_invitations
- project_files
- project_activity

**Workspaces**
- workspaces
- workspace_sessions
- workspace_resources
- workspace_events

**Git**
- repositories
- repository_members
- repository_branches
- repository_activity

Git itself should remain responsible for actual commits, trees, branches, and version history. The database stores platform metadata and permissions.

**Notebooks**
- notebooks
- notebook_permissions
- notebook_versions
- notebook_comments

**Packages**
- packages
- package_versions
- package_permissions
- package_api_tokens

**Computing**
- compute_nodes
- resource_quotas
- slurm_jobs
- job_logs
- resource_usage

**Community**
- forum_categories
- forum_posts
- forum_replies
- forum_tags
- post_tags
- votes
- user_reputation
- notifications
- reports

## 8. Security and Isolation

Security is a fundamental requirement because users can execute arbitrary Python and Linux commands.

The platform should implement:

- Individual user identities and access permissions.
- Strong authentication and session management.
- Project-level authorization.
- Isolated user execution environments.
- CPU and memory restrictions.
- Filesystem and storage restrictions.
- Network access policies.
- Package registry authentication.
- Secure Git credential management.
- API rate limiting.
- Audit logging.
- Automatic workspace cleanup.
- Backup and recovery.

For public multi-user deployments, separate Linux processes and Unix accounts alone should not be treated as sufficient security isolation. Use stronger sandboxing through containers or virtual machines where appropriate, especially for untrusted users. Slurm and cgroups provide resource scheduling and limits but are not complete security sandboxes.

## 9. Deployment Configurations

The application should support two configurations.

**Configuration A: Single Node**
- One Linux server.
- Local workspace execution.
- Local storage.
- Optional Slurm.
- Suitable for development, testing, and smaller deployments.

**Configuration B: Multi-Node HPC**
- Central control node.
- Multiple compute nodes.
- Slurm scheduler.
- Shared filesystem.
- Centralized resource management.
- Suitable for large-scale computing and scientific simulations.

The same frontend, backend, database schema, project system, package registry integration, and user experience should work in both configurations.

## 10. Development Roadmap

### Phase 1: Platform Foundation
- Authentication and user management.
- User dashboard.
- Project creation and management.
- Single-node deployment.
- JupyterHub and JupyterLab integration.
- Standalone Python script execution.
- Integrated terminal.

### Phase 2: Python Environment and Packages
- Integrate the existing private Python package server.
- Configure pip authentication.
- Python virtual environment management.
- Project dependency management.
- Package browser and documentation.

### Phase 3: Git Integration
- Git repository creation.
- Commit and history management.
- File diff and restore.
- Branch management.
- Push, pull, clone, and fork.
- Project and repository permissions.

### Phase 4: Collaboration
- Project sharing.
- Notebook sharing.
- Collaborative notebook editing.
- Comments and activity history.
- Public project publishing.

### Phase 5: Community Forum
- Categories and discussions.
- Replies and answers.
- Voting and reputation.
- Search and notifications.
- Moderation and administration.
- Project and notebook sharing in discussions.

### Phase 6: HPC Integration
- Multi-node deployment.
- Slurm integration.
- Compute node management.
- Interactive workspace scheduling.
- Batch job management.
- Shared storage.
- Resource quotas and monitoring.

### Phase 7: Advanced Features
- Pull requests and code reviews.
- Advanced notebook version comparison.
- Reproducible scientific workflows.
- Dataset and artifact management.
- Advanced monitoring.
- Platform analytics.

## 11. Expected Outcome

The final product will be a unified cloud Python development and scientific computing platform.

Users will be able to:

1. Register and create their own projects.
2. Open browser-based Python development environments.
3. Write and execute Python scripts.
4. Create and run Jupyter notebooks.
5. Install packages from the private Python registry.
6. Manage code using Git repositories.
7. Commit, branch, fork, and share projects.
8. Collaborate with other users.
9. Publish notebooks and technical projects.
10. Submit long-running scientific computation jobs.
11. Use single-node or multi-node HPC resources.
12. Participate in a technical community forum.

The platform will combine cloud development, version control, collaboration, private package distribution, and scientific computing into one extensible ecosystem.

**Product vision:** A unified environment where developers and researchers can create, execute, manage, share, and collaboratively improve Python projects without leaving the platform.

# Addition
- Use node packages with node<=20.
- Python packages with python=3.12
- download all used packages and assets. This platform will runs without connection to internet.
- Dark/light theme.
- English/Russian support. It only can be changed by admin.
