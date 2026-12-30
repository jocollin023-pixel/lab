import * as fs from 'fs';
import * as path from 'path';

/** Load KEY=VALUE pairs from backend/.env (if present). Real environment variables win. */
function loadDotEnv() {
  const file = path.resolve(__dirname, '..', '.env');

  if (!fs.existsSync(file)) return;

  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);

    if (!m || line.trim().startsWith('#')) continue;

    const value = m[2].replace(/^["']|["']$/g, '');

    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

loadDotEnv();

const env = (k: string, d = '') => process.env[k] ?? d;
const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
const bool = (k: string, d: boolean) =>
  process.env[k] ? ['1', 'true', 'yes'].includes(process.env[k]!.toLowerCase()) : d;

const dataDir = path.resolve(env('DATA_DIR', path.resolve(__dirname, '..', '..', 'data')));

/** DB_TYPE, or what DATABASE_URL points to; PostgreSQL by default */
function databaseType(): 'postgres' | 'mysql' {
  const type = env('DB_TYPE') || env('DATABASE_URL').split(':')[0] || 'postgres';

  if (type === 'postgresql') return 'postgres';

  if (type !== 'postgres' && type !== 'mysql')
    throw new Error(`Unknown database type "${type}": use postgres or mysql`);

  return type;
}

const dbType = databaseType();

export const config = {
  port: num('PORT', 4000),
  host: env('HOST', '127.0.0.1'),
  /** Proxies whose X-Forwarded-For is believed: addresses or networks, separated by commas */
  trustProxy: env('TRUST_PROXY') || 'loopback',
  /** Public origin of the platform (used in links and pip configuration) */
  publicUrl: env('PUBLIC_URL', 'http://localhost:3000'),
  db: {
    type: dbType,
    url: env('DATABASE_URL'),
    host: env('DB_HOST', 'localhost'),
    port: num('DB_PORT', dbType === 'mysql' ? 3306 : 5432),
    user: env('DB_USER', 'labx'),
    password: env('DB_PASSWORD', 'labx'),
    name: env('DB_NAME', 'labx'),
    sync: bool('DB_SYNC', true),
    /** MySQL: CA certificate file (PEM); connects over TLS and verifies the server against it */
    sslCa: env('DB_SSL_CA'),
  },
  redisUrl: env('REDIS_URL'),
  jwtSecret: env('JWT_SECRET', 'change-me-in-production-please'),
  jwtTtl: env('JWT_TTL', '7d'),
  cookieSecure: bool('COOKIE_SECURE', false),
  admin: {
    username: env('ADMIN_USERNAME', 'admin'),
    password: env('ADMIN_PASSWORD', 'admin12345'),
    email: env('ADMIN_EMAIL', 'admin@localhost'),
  },
  dataDir,
  projectsDir: path.join(dataDir, 'projects'),
  jobsDir: path.join(dataDir, 'jobs'),
  workspacesDir: path.join(dataDir, 'workspaces'),
  compute: {
    /** local | slurm */
    provider: env('COMPUTE_PROVIDER', 'local') as 'local' | 'slurm',
    python: env('PYTHON_BIN', process.platform === 'win32' ? 'python' : 'python3'),
    /** more Python interpreters projects can choose (paths, comma-separated); see compute/pythons.ts */
    pythonVersions: env('PYTHON_VERSIONS', ''),
    jupyter: env('JUPYTER_BIN', 'jupyter'),
    portMin: num('JUPYTER_PORT_MIN', 9100),
    portMax: num('JUPYTER_PORT_MAX', 9600),
    /** none | systemd | prlimit : how CPU/memory limits are applied by the local provider */
    limits: env('LOCAL_LIMITS', process.platform === 'linux' ? 'prlimit' : 'none'),
    /**
     * Optional command prefix used for every user process (sandboxing).
     * Placeholders: {user} {userId} {projectDir} {cpu} {memMb}
     * Example: "bwrap --die-with-parent --bind {projectDir} {projectDir} --ro-bind /usr /usr ..."
     */
    wrapper: env('EXEC_WRAPPER'),
    /**
     * Isolation of user code: auto (bubblewrap when available on Linux) | bwrap (required) | none.
     * See src/compute/sandbox.ts.
     */
    sandbox: env('SANDBOX', 'auto'),
    /** auto: use NVIDIA GPUs found by nvidia-smi (local provider) | none */
    gpuSupport: env('GPU_SUPPORT', 'auto'),
    nvidiaSmi: env('NVIDIA_SMI', 'nvidia-smi'),
    /** Slurm GRES name for GPUs (#SBATCH --gres=<name>:<count>) */
    slurmGpuGres: env('SLURM_GPU_GRES', 'gpu'),
    slurmPartition: env('SLURM_PARTITION'),
    slurmWorkspacePartition: env('SLURM_WORKSPACE_PARTITION'),
    /** Minutes an idle workspace is kept before automatic shutdown */
    idleWorkspaceMinutes: num('WORKSPACE_IDLE_MINUTES', 120),
  },
  hub: {
    /** Internal URL of the py-node-hub server, as reached from the backend */
    url: env('HUB_URL', 'http://127.0.0.1:8000').replace(/\/$/, ''),
    /** URL shown to users / used by pip inside workspaces */
    publicUrl: env('HUB_PUBLIC_URL', env('HUB_URL', 'http://127.0.0.1:8000')).replace(/\/$/, ''),
    /** Optional read-scoped API key used for browsing when the user has not linked a key */
    serviceToken: env('HUB_SERVICE_TOKEN'),
    defaultPythonRepo: env('HUB_PYTHON_REPO', 'pypi'),
  },
};

export function ensureDirs() {
  for (const d of [config.dataDir, config.projectsDir, config.jobsDir, config.workspacesDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
}
