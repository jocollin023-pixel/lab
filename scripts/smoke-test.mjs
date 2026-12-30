// End-to-end API smoke test. Usage: node scripts/smoke-test.mjs [http://localhost:4000] [adminUser] [adminPass]
const BASE = (process.argv[2] || 'http://localhost:4000') + '/api';
const ADMIN = process.argv[3] || 'admin';
const PASS = process.argv[4] || 'admin12345';

let failures = 0;
function client() {
  let cookie = '';
  return async (method, path, body) => {
    const res = await fetch(BASE + path, {
      method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
}
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const admin = client();
const alice = client();
const bob = client();
const sfx = Date.now().toString(36);

let r = await admin('POST', '/auth/login', { username: ADMIN, password: PASS });
check('admin login', r.status === 200, JSON.stringify(r.data));
r = await admin('PUT', '/admin/settings', { language: 'ru' });
check('admin sets language', r.data.language === 'ru');
r = await alice('GET', '/settings/public');
check('public settings expose language', r.data.language === 'ru');
await admin('PUT', '/admin/settings', { language: 'en' });

r = await alice('POST', '/auth/register', { username: 'alice' + sfx, email: `alice${sfx}@ex.com`, password: 'password123' });
check('register alice', r.status === 201, JSON.stringify(r.data));
r = await bob('POST', '/auth/register', { username: 'bob' + sfx, email: `bob${sfx}@ex.com`, password: 'password123' });
check('register bob', r.status === 201);
r = await bob('PUT', '/me/settings', { language: 'ru', theme: 'dark' });
check('user cannot set language', r.data.language === undefined && r.data.theme === 'dark');
r = await bob('PUT', '/admin/settings', { language: 'ru' });
check('non-admin blocked from admin API', r.status === 403);

r = await alice('POST', '/projects', { name: 'Smoke ' + sfx, template: 'simulation' });
check('create project', r.status === 201, JSON.stringify(r.data));
const pid = r.data.id;
r = await alice('GET', `/projects/${pid}/files`);
check('list files', Array.isArray(r.data) && r.data.some((f) => f.name === 'main.py'), JSON.stringify(r.data));
r = await alice('PUT', `/projects/${pid}/files/content`, { path: 'hello.py', content: 'import sys\nprint("hi", sys.version_info[0])\nname = input()\nprint("got", name)\n' });
check('write file', r.data.ok);
r = await alice('GET', `/projects/${pid}/files/content?path=hello.py`);
check('read file', r.data.content?.includes('print'));
r = await alice('GET', `/projects/${pid}/files/content?path=../../etc/passwd`);
check('path traversal blocked', r.status === 403);

r = await alice('GET', `/projects/${pid}/git/status`);
check('git status shows new file', r.data.initialized && r.data.files.some((f) => f.path === 'hello.py'), JSON.stringify(r.data));
r = await alice('POST', `/projects/${pid}/git/commit`, { message: 'Add hello' });
check('git commit', r.status === 201 && r.data.subject === 'Add hello', JSON.stringify(r.data));
r = await alice('GET', `/projects/${pid}/git/log`);
check('git log', r.data.length === 2);
r = await alice('POST', `/projects/${pid}/git/branches`, { name: 'feature', checkout: true });
check('create branch', r.status === 201);
await alice('PUT', `/projects/${pid}/files/content`, { path: 'feature.py', content: 'print("feature")\n' });
await alice('POST', `/projects/${pid}/git/commit`, { message: 'Feature work' });
await alice('POST', `/projects/${pid}/git/checkout`, { name: 'main' });
r = await alice('POST', `/projects/${pid}/git/pulls`, { title: 'Add feature', sourceBranch: 'feature', targetBranch: 'main' });
check('open pull request', r.status === 201, JSON.stringify(r.data));
r = await alice('GET', `/projects/${pid}/git/pulls/1`);
check('PR diff', r.data.diff?.includes('feature.py'), JSON.stringify(r.data).slice(0, 300));
r = await alice('POST', `/projects/${pid}/git/pulls/1/merge`);
check('merge PR', r.status === 200, JSON.stringify(r.data));

// interactive run with stdin
r = await alice('POST', `/projects/${pid}/runs`, { path: 'hello.py' });
check('start run', r.status === 201, JSON.stringify(r.data));
const runId = r.data.id;
await alice('POST', `/projects/${pid}/runs/${runId}/stdin`, { data: 'labx\n' });
let snap;
for (let i = 0; i < 30; i++) { await sleep(300); snap = (await alice('GET', `/projects/${pid}/runs/${runId}`)).data; if (snap.exitCode !== null) break; }
const out = (snap.output || []).map((o) => o.data).join('');
check('run output + stdin', snap.exitCode === 0 && out.includes('got labx'), JSON.stringify(snap));

// batch job
// A program that writes a new number five times a second: it runs as long as the number changes
const BEAT = "import time; [(open('beat.txt', 'w').write(str(time.time())), time.sleep(0.2)) for i in range(300)]";
const readBeat = async () => (await alice('GET', `/projects/${pid}/files/content?path=beat.txt`)).data.content;
async function beatStopped() {
  const before = await readBeat();
  await sleep(1000);
  const after = await readBeat();
  await alice('DELETE', `/projects/${pid}/files?path=beat.txt`); // so that the next check needs a new one
  return !!before && before === after;
}
r = await alice('POST', '/jobs', { projectId: pid, command: 'simulate.py --steps 50', timeLimitMin: 5 });
check('submit job', r.status === 201, JSON.stringify(r.data));
const jobId = r.data.id;
let job;
for (let i = 0; i < 40; i++) { await sleep(500); job = (await alice('GET', `/jobs/${jobId}`)).data; if (!['queued', 'running'].includes(job.status)) break; }
check('job completed', job.status === 'completed', JSON.stringify(job));
r = await alice('GET', `/jobs/${jobId}/logs?stream=stdout`);
check('job logs', r.data.content?.includes('final x='), JSON.stringify(r.data));
check('job outputs listed', job.outputs?.some((o) => o.path === 'result.txt'), JSON.stringify(job.outputs));
r = await alice('POST', '/jobs', { projectId: pid, kind: 'shell', command: `python -c "${BEAT}"`, timeLimitMin: 5 });
const longJob = r.data.id;
await sleep(1500);
r = await alice('POST', `/jobs/${longJob}/cancel`);
check('cancel job', r.status === 200, JSON.stringify(r.data));
check('cancelled job really stopped', await beatStopped());

// stopping an interactive script
await alice('PUT', `/projects/${pid}/files/content`, { path: 'beat.py', content: BEAT });
r = await alice('POST', `/projects/${pid}/runs`, { path: 'beat.py' });
await sleep(1500);
await alice('DELETE', `/projects/${pid}/runs/${r.data.id}`);
await sleep(4000); // time to end by itself before it is killed
check('stopped script really stopped', await beatStopped());

// sharing
r = await bob('GET', `/projects/${pid}`);
check('private project hidden from bob', r.status === 404);
r = await alice('POST', `/projects/${pid}/invitations`, { user: 'bob' + sfx, role: 'viewer' });
check('invite bob', r.status === 201, JSON.stringify(r.data));
r = await bob('GET', '/notifications');
check('bob notified', r.data.items?.some((n) => n.type === 'project.invitation'));
r = await bob('GET', '/invitations');
r = await bob('POST', `/invitations/${r.data[0].id}/accept`);
check('bob accepts', r.data.projectId === pid);
r = await bob('PUT', `/projects/${pid}/files/content`, { path: 'x.py', content: '' });
check('viewer cannot write', r.status === 403);
r = await bob('POST', `/projects/${pid}/runs`, { path: 'hello.py' });
check('viewer cannot execute', r.status === 403);
r = await alice('PUT', `/projects/${pid}`, { visibility: 'public' });
// a public project shows its jobs to everyone, but only the submitter and project admins may delete them
const carol = client();
await carol('POST', '/auth/register', { username: 'carol' + sfx, email: `carol${sfx}@ex.com`, password: 'password123' });
r = await carol('GET', `/jobs/${jobId}`);
check('visitor sees job of public project', r.status === 200 && r.data.canManage === false, JSON.stringify(r.data));
r = await carol('DELETE', `/jobs/${jobId}`);
check('visitor cannot delete job', r.status === 403 && (await alice('GET', `/jobs/${jobId}`)).status === 200, JSON.stringify(r.data));
r = await bob('DELETE', `/jobs/${jobId}`);
check('viewer cannot delete job', r.status === 403, JSON.stringify(r.data));
r = await alice('DELETE', `/jobs/${jobId}`);
check('submitter deletes job', r.status === 200 && (await alice('GET', `/jobs/${jobId}`)).status === 404, JSON.stringify(r.data));
r = await bob('POST', `/projects/${pid}/fork`, { name: 'Bob fork' });
check('fork project', r.status === 201, JSON.stringify(r.data));
const forkId = r.data.id;
r = await bob('GET', `/projects/${forkId}/git/log`);
check('fork keeps history', r.data.length >= 3, JSON.stringify(r.data).slice(0, 200));

// forum
r = await alice('GET', '/forum/categories');
check('forum categories', r.data.length === 7);
const cat = r.data[0].id;
r = await alice('POST', '/forum/posts', { categoryId: cat, title: 'How to vectorize this loop?', body: 'See my project. @bob' + sfx, tags: ['numpy', 'performance'], projectId: pid });
check('create post with public project', r.status === 201, JSON.stringify(r.data));
const postId = r.data.id;
r = await bob('POST', `/forum/posts/${postId}/replies`, { body: 'Use `np.cumsum`.' });
check('reply', r.status === 201);
const replyId = r.data.id;
r = await alice('POST', '/forum/vote', { targetType: 'reply', targetId: replyId, value: 1 });
check('upvote', r.data.score === 1);
r = await alice('POST', `/forum/posts/${postId}/accept`, { replyId });
check('accept answer', r.status === 200);
r = await bob('GET', '/auth/me');
check('reputation awarded', r.data.user.reputation === 25, JSON.stringify(r.data.user));
r = await alice('GET', '/forum/posts?q=vectorize');
check('forum search', r.data.items?.some((p) => p.id === postId));
await alice('PUT', `/projects/${pid}`, { visibility: 'private' });
r = await bob('GET', `/forum/posts/${postId}`);
check('private project hidden from post', r.data.project === null);

// admin
r = await admin('GET', '/admin/monitoring');
check('monitoring', r.data.nodes?.length >= 1, JSON.stringify(r.data).slice(0, 200));
r = await admin('GET', '/admin/audit');
check('audit log', r.data.total > 0);
// proxies append the real address, so the first one here is an invention that must not count
await fetch(BASE + '/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9, 198.51.100.7' },
  body: JSON.stringify({ username: 'forged' + sfx, password: 'wrong' }),
});
await sleep(300);
r = await admin('GET', '/admin/audit?action=login_failed');
const forged = r.data.items?.find((entry) => entry.target === 'forged' + sfx);
check('forged client address ignored', forged && forged.ip !== '203.0.113.9', JSON.stringify(forged));

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
