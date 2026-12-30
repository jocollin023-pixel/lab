// Lab 8: many requests race for the last CPUs (chapter 18).
// Run: node docs/developer/labs/lab8-reservation-race.mjs
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LIMIT = 4;

class Database {
  jobs = [];

  async usedCpus() {
    const used = this.jobs.reduce((sum, job) => sum + job.cpus, 0);

    await sleep(5); // the answer travels, and is already old when it arrives

    return used;
  }

  async insert(job) {
    await sleep(5);
    this.jobs.push(job);
  }
}

async function reserve(db, name, cpus) {
  const used = await db.usedCpus();

  if (used + cpus > LIMIT) throw new Error(`${name}: ${used} of ${LIMIT} CPUs in use`);

  await db.insert({ name, cpus });
}

class Resources {
  lock = Promise.resolve();

  serialize(fn) {
    const run = this.lock.catch(() => undefined).then(fn);

    this.lock = run;

    return run;
  }
}

async function experiment(title, start) {
  const db = new Database();
  const results = await Promise.allSettled(['A', 'B', 'C', 'D'].map((name) => start(db, name)));

  console.log(`\n${title}`);
  results.forEach((result, i) => console.log(`   ${'ABCD'[i]}: ${result.reason?.message ?? 'accepted'}`));

  const used = db.jobs.reduce((sum, job) => sum + job.cpus, 0);

  console.log(`   CPUs in use: ${used} of ${LIMIT} ${used > LIMIT ? '<- LIMIT EXCEEDED' : '(correct)'}`);
}

console.log('Four requests for 2 CPUs each arrive at the same moment.');
await experiment('Without a lock', (db, name) => reserve(db, name, 2));

const resources = new Resources();

await experiment('With serialize()', (db, name) => resources.serialize(() => reserve(db, name, 2)));

// Two processes have two locks. This is why the lock must move to the database when LabX grows.
const processes = [new Resources(), new Resources()];
let turn = 0;

await experiment('Two API processes, each with its own lock', (db, name) =>
  processes[turn++ % 2].serialize(() => reserve(db, name, 2)),
);
