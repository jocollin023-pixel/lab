// Lab 4: topics with permission checks (chapter 9).
// Run: node docs/developer/labs/lab4-topics.mjs
import { EventEmitter } from 'node:events';

const bus = new EventEmitter(); // services write here and do not know who listens

class Gateway {
  rooms = new Map();
  authorizers = new Map();

  constructor() {
    bus.on('event', ({ topic, data }) => {
      for (const client of this.rooms.get(topic) ?? []) client.receive(topic, data);
    });
  }

  registerTopic(prefix, check) {
    this.authorizers.set(prefix, check);
  }

  async subscribe(client, topic) {
    const [prefix, id] = topic.split(':');
    const check = this.authorizers.get(prefix);

    if (!check || !(await check(client.userId, id))) return false; // unknown topics are closed

    if (!this.rooms.has(topic)) this.rooms.set(topic, new Set());

    this.rooms.get(topic).add(client);

    return true;
  }

  disconnect(client) {
    for (const room of this.rooms.values()) room.delete(client);
  }
}

class Client {
  constructor(name, userId) {
    this.name = name;
    this.userId = userId;
  }

  receive(topic, data) {
    console.log(`   ${this.name} receives ${topic}`, data);
  }
}

const jobs = { 42: { owner: 1, status: 'running' } };
const gateway = new Gateway();

gateway.registerTopic('job', async (userId, id) => jobs[id]?.owner === userId);

function finishJob(id) {
  jobs[id].status = 'completed'; // the truth is stored first …
  bus.emit('event', { topic: `job:${id}`, data: { status: 'completed' } }); // … then announced
}

const ana = new Client('Ana', 1);
const ben = new Client('Ben', 2);

console.log('Ana subscribes to job:42      ', await gateway.subscribe(ana, 'job:42'));
console.log('Ben subscribes to job:42      ', await gateway.subscribe(ben, 'job:42'), '(not Ben\'s job)');
console.log('Ana subscribes to project:9   ', await gateway.subscribe(ana, 'project:9'), '(no check registered)');

console.log('\nAna loses the connection, and the job finishes meanwhile:');
gateway.disconnect(ana);
finishJob(42);
console.log('   nobody receives anything: the event is lost');

console.log('\nAna reconnects, subscribes again and reloads:');
await gateway.subscribe(ana, 'job:42');
console.log('   status from the database:', jobs[42].status);

console.log('\nThe next event arrives normally:');
bus.emit('event', { topic: 'job:42', data: { status: 'archived' } });
