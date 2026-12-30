// Lab 5: two editors merge, and how a lost history doubles the text (chapter 10).
// Run: node docs/developer/labs/lab5-crdt.mjs     (needs: npm install in backend/)
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../../backend/package.json', import.meta.url));
const Y = require('yjs');

const textOf = (doc) => doc.getText('source');

// The exchange LabX uses on join: "this is what I have" -> "this is what you lack"
function sync(a, b) {
  const forB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const forA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));

  // The origin 'remote' tells the undo manager that these are not the local user's edits
  Y.applyUpdate(b, forB, 'remote');
  Y.applyUpdate(a, forA, 'remote');

  return forA.length + forB.length;
}

console.log('1. Positions are not stable');
let plain = 'cat';

plain = 'the ' + plain; // Ben's change arrives first
plain = plain.slice(0, 3) + 's' + plain.slice(3); // Ana meant "after cat"
console.log('   plain text:', plain);

console.log('\n2. The same edits with a CRDT, while both are offline');
const ana = new Y.Doc();
const ben = new Y.Doc();

textOf(ana).insert(0, 'cat');
sync(ana, ben);
textOf(ana).insert(3, 's');
textOf(ben).insert(0, 'the ');
console.log(`   before:  Ana "${textOf(ana)}"   Ben "${textOf(ben)}"`);

const bytes = sync(ana, ben);

console.log(`   after:   Ana "${textOf(ana)}"   Ben "${textOf(ben)}"   (${bytes} bytes exchanged)`);

console.log('\n3. Undo affects only your own edits');
const undo = new Y.UndoManager(textOf(ana));

textOf(ana).insert(8, '!');
sync(ana, ben);
textOf(ben).insert(textOf(ben).length, ' sleep');
sync(ana, ben);
undo.undo();
console.log(`   Ana undoes "!": "${textOf(ana)}"`);

console.log('\n4. The server restarts and builds a NEW history from the file');
const browser = new Y.Doc();

textOf(browser).insert(0, 'hello');

const restarted = new Y.Doc();

textOf(restarted).insert(0, 'hello');
sync(browser, restarted);
console.log('   merged:', JSON.stringify(textOf(restarted).toString()), '<- doubled');

console.log('\n5. The server restores the saved history instead');
const browser2 = new Y.Doc();

textOf(browser2).insert(0, 'hello');

const savedState = Y.encodeStateAsUpdate(browser2); // LabX keeps this in data/collab/
const restored = new Y.Doc();

Y.applyUpdate(restored, savedState);
sync(browser2, restored);
console.log('   merged:', JSON.stringify(textOf(restored).toString()));

console.log('\n6. No saved history: compare epochs before merging');
const server = { epoch: 'new-epoch', doc: restarted0() };
let local = { epoch: 'old-epoch', doc: browser2 };

if (local.epoch !== server.epoch) local = { epoch: server.epoch, doc: new Y.Doc() }; // discard, then sync
sync(local.doc, server.doc);
console.log('   merged:', JSON.stringify(textOf(local.doc).toString()));

function restarted0() {
  const doc = new Y.Doc();

  textOf(doc).insert(0, 'hello');

  return doc;
}
