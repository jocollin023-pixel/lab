// Lab 9: a long-lived worker that answers questions by id (chapter 17).
// Uses LabX's real worker, backend/assets/complete_server.py. Needs a Python with jedi.
// Run: node docs/developer/labs/lab9-completion-worker.mjs
import { spawn } from 'node:child_process';
import os from 'node:os';
import { findPython, repoFile } from './python.mjs';

class Worker {
  buffer = '';
  waiting = new Map();
  nextId = 1;
  chunks = 0;

  constructor(command, args) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.read(chunk));
    this.child.on('exit', () => {
      for (const resolve of this.waiting.values()) resolve({ error: 'worker ended' });

      this.waiting.clear();
    });
  }

  // A chunk may hold half a line or several lines
  read(chunk) {
    this.chunks++;
    this.buffer += chunk;

    const lines = this.buffer.split('\n');

    this.buffer = lines.pop(); // the last part has no line break yet

    for (const line of lines) {
      const answer = JSON.parse(line);

      this.waiting.get(answer.id)?.(answer);
      this.waiting.delete(answer.id);
    }
  }

  ask(question) {
    const id = this.nextId++;

    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.child.stdin.write(JSON.stringify({ id, ...question }) + '\n');
    });
  }

  stop() {
    this.child.stdin.end(); // the worker's loop ends with its input
  }
}

const worker = new Worker(findPython(), [repoFile('backend/assets/complete_server.py'), os.tmpdir()]);

async function complete(source) {
  const lines = source.split('\n');
  const started = performance.now();
  const answer = await worker.ask({ source, line: lines.length, column: lines.at(-1).length });
  const ms = Math.round(performance.now() - started);

  if (answer.error) console.log('   note:', answer.error);

  const names = (answer.items ?? []).map((item) => item.name);

  console.log(`   ${lines.at(-1).padEnd(14)} ${String(ms).padStart(5)} ms  ${names.slice(0, 6).join(', ')}`);
}

console.log('The first question includes the start of the process; the next one is fast:');
await complete('import json\njson.');
await complete('import json\njson.d');

console.log('\nThree questions at once. Each answer finds its question by id:');
await Promise.all([complete('import math\nmath.s'), complete('import os\nos.path.j'), complete('text = "a"\ntext.up')]);

const source = 'def area(width, height=2):\n    """Area of a rectangle."""\n\narea(3, ';
const { signature } = await worker.ask({ op: 'signatures', source, line: 4, column: 8 });

console.log('\nSignature hint:', signature);
worker.stop();
