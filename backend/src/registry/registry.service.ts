import { BadGatewayException, BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import * as crypto from 'crypto';
import { Repository } from 'typeorm';
import { TtlCache } from '../common/ttl-cache';
import { decryptSecret } from '../common/util';
import { config } from '../config';
import { User } from '../entities';

/** Package indexes and latest versions are fetched again after a minute */
const REGISTRY_CACHE_MS = 60_000;

export interface HubFile {
  filename: string;
  url: string;
  version: string;
  requiresPython?: string;
  yanked?: boolean;
  sha256?: string;
  kind: 'wheel' | 'sdist' | 'other';
}

function decodeHtml(s: string) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

export function normalize(name: string) {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** Extract the version from a wheel / sdist filename */
export function versionFromFilename(filename: string): { version: string; kind: HubFile['kind'] } {
  if (filename.endsWith('.whl')) return { version: filename.split('-')[1] || '?', kind: 'wheel' };

  const m = filename.match(/^(.+?)-(\d[^-]*?)\.(tar\.gz|zip|tar\.bz2)$/);

  if (m) return { version: m[2], kind: 'sdist' };

  return { version: '?', kind: 'other' };
}

function cmpVersion(a: string, b: string) {
  const pa = a.split(/[.+-]/);
  const pb = b.split(/[.+-]/);

  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '';
    const y = pb[i] ?? '';
    const nx = Number(x);
    const ny = Number(y);

    if (!isNaN(nx) && !isNaN(ny) && nx !== ny) return nx - ny;

    if (x !== y) return x < y ? -1 : 1;
  }

  return 0;
}

/**
 * Integration with the existing py-node-hub private package server (Django). LabX never stores
 * packages itself: it browses the hub's PEP 503 index / npm registry, forwards uploads with the
 * user's own API key, and configures pip inside workspaces to install from the hub.
 */
@Injectable()
export class RegistryService {
  constructor(@InjectRepository(User) private users: Repository<User>) {}

  /** Package names of a Python repository, per repository and token, kept for a minute (suggestions while typing) */
  private indexCache = new TtlCache<Promise<string[] | null>>(REGISTRY_CACHE_MS, 200);

  private latestCache = new TtlCache<Promise<string | undefined>>(REGISTRY_CACHE_MS, 2000);

  /** Latest (non-yanked) version of a Python package, cached for a minute; undefined when it cannot be read */
  private pythonLatest(
    repo: string,
    name: string,
    userId?: string,
    token?: string | null,
  ): Promise<string | undefined> {
    const key = `${repo}|${token || ''}|${normalize(name)}`;

    return this.latestCache.getOrSet(key, () =>
      this.pythonPackage(repo, name, userId)
        .then((p: any) => p.latest || undefined)
        .catch(() => undefined),
    );
  }

  private pythonIndex(repo: string, token: string | null): Promise<string[] | null> {
    const key = `${repo}|${token || ''}`;

    return this.indexCache.getOrSet(key, () =>
      (async () => {
        const r = await this.fetchHub(`/python/${repo}/simple/`, token);

        if (!r.ok) return null;

        const html = await r.text();

        return [...html.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => decodeHtml(m[1]).trim());
      })().catch(() => null),
    );
  }

  /**
   * Candidates for what is being typed in a pip install box: package names ("num" → numpy, numexpr…), or, after
   * a version operator, that package's versions ("numpy==1.2" → numpy==1.26.4…). Never throws: an unreachable
   * registry gives no suggestions.
   */
  async suggestPython(
    repo: string,
    userId: string | undefined,
    q: string,
    limit = 10,
  ): Promise<{ items: { value: string; label?: string }[] }> {
    q = q.trim();

    if (!q || !/^[\w-]+$/.test(repo) || q.length > 120) return { items: [] };

    const spec = q.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(===|==|>=|<=|~=|!=|>|<)\s*([\w.+!*-]*)$/);

    if (spec) {
      const [, name, extras = '', op, typed] = spec;
      const pkg: any = await this.pythonPackage(repo, name, userId).catch(() => null);
      const versions: string[] = (pkg?.versions || []).filter((v: string) => v.startsWith(typed));

      return {
        items: versions.slice(0, limit).map((v) => ({
          value: `${pkg.name || name}${extras}${op}${v}`,
          label: v === pkg.latest ? 'latest' : undefined,
        })),
      };
    }

    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(q)) return { items: [] };

    const token = await this.userToken(userId);
    const names = await this.pythonIndex(repo, token);

    if (!names) return { items: [] };

    const n = normalize(q);
    const scored = names
      .map((name) => {
        const k = normalize(name);

        return { name, rank: k === n ? 0 : k.startsWith(n) ? 1 : k.includes(n) ? 2 : -1, len: k.length };
      })
      .filter((x) => x.rank >= 0);

    scored.sort((a, b) => a.rank - b.rank || a.len - b.len || a.name.localeCompare(b.name));

    const top = scored.slice(0, limit);
    // each name shows its latest version (looked up in parallel, cached)
    const latest = await Promise.all(top.map((x) => this.pythonLatest(repo, x.name, userId, token)));

    return { items: top.map((x, i) => ({ value: x.name, label: latest[i] })) };
  }

  /** Package names in a Node.js repository that match what is typed in the packages page search (ranked like suggestPython) */
  async suggestNode(
    repo: string,
    userId: string | undefined,
    q: string,
    limit = 10,
  ): Promise<{ items: { value: string; label?: string }[] }> {
    q = q.trim();

    if (!q || !/^[\w-]+$/.test(repo) || q.length > 120 || !/^(@[\w.-]+\/?)?[\w.-]*$/.test(q)) return { items: [] };

    const r: any = await this.searchNode(repo, userId, q).catch(() => null);
    const n = q.toLowerCase();
    const scored = (r?.items || []).map((p: any) => {
      const k = String(p.name).toLowerCase();

      return {
        name: p.name,
        version: p.version,
        rank: k === n ? 0 : k.startsWith(n) ? 1 : k.includes(n) ? 2 : 3,
        len: k.length,
      };
    });

    scored.sort((a: any, b: any) => a.rank - b.rank || a.len - b.len || a.name.localeCompare(b.name));

    return { items: scored.slice(0, limit).map((x: any) => ({ value: x.name, label: x.version || undefined })) };
  }

  async userToken(userId?: string | null): Promise<string | null> {
    if (!userId) return null;

    const user = await this.users
      .createQueryBuilder('u')
      .addSelect('u.hubTokenEnc')
      .where('u.id = :id', { id: userId })
      .getOne();

    return decryptSecret(user?.hubTokenEnc);
  }

  private authHeader(token: string | null): Record<string, string> {
    const t = token || config.hub.serviceToken;

    return t ? { Authorization: 'Basic ' + Buffer.from(`__token__:${t}`).toString('base64') } : {};
  }

  private async fetchHub(path: string, token: string | null, init: RequestInit = {}) {
    let res: Response;

    try {
      res = await fetch(config.hub.url + path, {
        ...init,
        headers: {
          'User-Agent': 'pip/24.0 LabX',
          ...this.authHeader(token),
          ...((init.headers as Record<string, string>) || {}),
        },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      throw new BadGatewayException(`Package registry unreachable at ${config.hub.url}`);
    }

    return res;
  }

  async status(userId?: string) {
    let reachable = false;

    try {
      const r = await fetch(config.hub.url + '/api/v1/repositories/', {
        signal: AbortSignal.timeout(4000),
        headers: this.authHeader(await this.userToken(userId)),
      });

      reachable = r.status < 500;
    } catch {}

    return {
      url: config.hub.publicUrl,
      reachable,
      defaultRepo: config.hub.defaultPythonRepo,
      linked: !!(await this.userToken(userId)),
      serviceToken: !!config.hub.serviceToken,
    };
  }

  async repositories(userId?: string) {
    const r = await this.fetchHub('/api/v1/repositories/', await this.userToken(userId));

    if (r.status === 401) return { repositories: [], authRequired: true };

    if (!r.ok) throw new BadGatewayException(`Registry error ${r.status}`);

    const data: any = await r.json();

    return { repositories: data.repositories || [] };
  }

  async listPython(repo: string, userId: string | undefined, q = '', page = 1) {
    if (!/^[\w-]+$/.test(repo)) throw new BadRequestException('Invalid repository');

    const r = await this.fetchHub(`/python/${repo}/simple/`, await this.userToken(userId));

    if (r.status === 401 || r.status === 403)
      return { items: [], total: 0, authRequired: true, message: (await r.text()).slice(0, 300) };

    if (r.status === 404) throw new NotFoundException('Repository not found');

    if (!r.ok) throw new BadGatewayException(`Registry error ${r.status}`);

    const html = await r.text();
    const names = [...html.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => decodeHtml(m[1]).trim());
    const filtered = q ? names.filter((name) => normalize(name).includes(normalize(q))) : names;

    filtered.sort((a, b) => a.localeCompare(b));

    const size = 50;

    return {
      items: filtered.slice((page - 1) * size, page * size).map((name) => ({ name, ecosystem: 'python' })),
      total: filtered.length,
      pageSize: size,
    };
  }

  async searchNode(repo: string, userId: string | undefined, q = '') {
    if (!/^[\w-]+$/.test(repo)) throw new BadRequestException('Invalid repository');

    const r = await this.fetchHub(
      `/node/${repo}/-/v1/search?text=${encodeURIComponent(q)}&size=100`,
      await this.userToken(userId),
    );

    if (r.status === 401 || r.status === 403) return { items: [], total: 0, authRequired: true };

    if (!r.ok) throw new BadGatewayException(`Registry error ${r.status}`);

    const data: any = await r.json();

    return {
      items: (data.objects || []).map((o: any) => ({
        name: o.package.name,
        version: o.package.version,
        description: o.package.description,
        ecosystem: 'node',
      })),
      total: data.total || 0,
      pageSize: 100,
    };
  }

  async pythonPackage(repo: string, name: string, userId?: string) {
    if (!/^[\w-]+$/.test(repo) || !/^[\w.-]+$/.test(name)) throw new BadRequestException('Invalid name');

    const r = await this.fetchHub(`/python/${repo}/simple/${normalize(name)}/`, await this.userToken(userId));

    if (r.status === 404) throw new NotFoundException('Package not found');

    if (r.status === 401 || r.status === 403) return { authRequired: true, name, files: [], versions: [] };

    if (!r.ok) throw new BadGatewayException(`Registry error ${r.status}`);

    const html = await r.text();
    const files: HubFile[] = [];

    for (const m of html.matchAll(/<a ([^>]*)>([^<]+)<\/a>/g)) {
      const attrs = m[1];
      const href = decodeHtml(attrs.match(/href="([^"]+)"/)?.[1] || '');
      const filename = decodeHtml(m[2]).trim();
      const { version, kind } = versionFromFilename(filename);

      files.push({
        filename,
        url: href.split('#')[0],
        version,
        kind,
        requiresPython: decodeHtml(attrs.match(/data-requires-python="([^"]*)"/)?.[1] || '') || undefined,
        yanked: /data-yanked/.test(attrs),
        sha256: href.match(/#sha256=([a-f0-9]+)/)?.[1],
      });
    }

    const versions = [...new Set(files.map((file) => file.version))].sort(cmpVersion).reverse();

    return {
      name,
      repo,
      versions,
      files,
      latest: versions.find((v) => files.some((file) => file.version === v && !file.yanked)) || versions[0],
      hubPage: `${config.hub.publicUrl}/p/${repo}/${normalize(name)}/`,
      install: this.installCommands(repo, name),
    };
  }

  async nodePackage(repo: string, name: string, userId?: string) {
    if (!/^[\w-]+$/.test(repo)) throw new BadRequestException('Invalid repository');

    const r = await this.fetchHub(`/node/${repo}/${name.replace('/', '%2f')}`, await this.userToken(userId));

    if (r.status === 404) throw new NotFoundException('Package not found');

    if (!r.ok) throw new BadGatewayException(`Registry error ${r.status}`);

    const doc: any = await r.json();
    const versions = Object.keys(doc.versions || {})
      .sort(cmpVersion)
      .reverse();

    return {
      name,
      repo,
      versions,
      latest: doc['dist-tags']?.latest,
      description: doc.description,
      readme: doc.readme,
      hubPage: `${config.hub.publicUrl}/p/${repo}/${name}/`,
      install: { npm: `npm install ${name} --registry ${config.hub.publicUrl}/node/${repo}/` },
    };
  }

  installCommands(repo: string, name: string) {
    const index = `${config.hub.publicUrl}/python/${repo}/simple/`;

    return {
      workspace: `pip install ${name}`,
      pip: `pip install ${name} --index-url ${index}`,
      requirements: `--index-url ${index}\n${name}`,
    };
  }

  /** Forward a wheel / sdist to the hub's twine-compatible upload API using the user's key */
  async uploadPython(userId: string, repo: string, file: Express.Multer.File) {
    const token = await this.userToken(userId);

    if (!token) throw new BadRequestException('Link your registry API key (with publish scope) in Settings first');

    if (!/^[\w-]+$/.test(repo)) throw new BadRequestException('Invalid repository');

    const fname = file.originalname;

    if (!/\.(whl|tar\.gz)$/.test(fname)) throw new BadRequestException('Only .whl and .tar.gz files can be uploaded');

    const { version, kind } = versionFromFilename(fname);
    const name = fname.endsWith('.whl') ? fname.split('-')[0] : fname.replace(/-\d[^-]*\.tar\.gz$/, '');
    const form = new FormData();

    form.append(':action', 'file_upload');
    form.append('protocol_version', '1');
    form.append('metadata_version', '2.1');
    form.append('name', name);
    form.append('version', version);
    form.append('filetype', kind === 'wheel' ? 'bdist_wheel' : 'sdist');
    form.append('pyversion', kind === 'wheel' ? fname.split('-')[2] || 'py3' : 'source');
    form.append('sha256_digest', crypto.createHash('sha256').update(file.buffer).digest('hex'));
    form.append('content', new Blob([file.buffer]), fname);

    const r = await this.fetchHub(`/python/${repo}/legacy/`, token, {
      method: 'POST',
      body: form as any,
      headers: { 'User-Agent': 'twine/5.0 LabX' },
    });
    const text = (await r.text()).trim();

    if (!r.ok) throw new BadRequestException(`Upload rejected (${r.status}): ${text.slice(0, 500)}`);

    return { ok: true, name, version, message: text.slice(0, 500) };
  }

  /** Environment variables that point pip (inside workspaces, terminals, jobs) at the hub */
  async pipEnv(userId: string): Promise<Record<string, string>> {
    const token = await this.userToken(userId);
    const base = new URL(config.hub.publicUrl);
    const index = new URL(`${config.hub.publicUrl}/python/${config.hub.defaultPythonRepo}/simple/`);

    if (token) {
      index.username = '__token__';
      index.password = token;
    }

    const env: Record<string, string> = {
      PIP_INDEX_URL: index.toString(),
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
      LABX_REGISTRY_URL: config.hub.publicUrl,
      npm_config_registry: `${config.hub.publicUrl}/node/npm/`,
    };

    if (base.protocol === 'http:') env.PIP_TRUSTED_HOST = base.hostname;

    return env;
  }
}
