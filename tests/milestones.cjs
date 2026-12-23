// The arcade milestones the browser page announces (web/shell.html): each at its
// moment, not before, and once. Runs the page's own block under Node.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const page = fs.readFileSync(path.join(__dirname, '..', 'web', 'shell.html'), 'utf8');
const block = page.split('// BEGIN milestones')[1].split('// END milestones')[0];
const kinds = ['strips', 'strips', 'strips', 'city', 'city', 'compile', 'compile'];

function load(bench) {
  const sent = [];
  const window = { dispatchEvent: (e) => sent.push(e.detail), StrataBench: { requested: !!bench } };
  class CustomEvent { constructor(type, init) { assert.strictEqual(type, 'arcade:reached'); this.detail = init.detail; } }
  // tappedAt is set by the page's pointerup listener, outside the block.
  const api = new Function('window', 'StrataBench', 'CustomEvent', 'kinds',
    block + '; return { chose, milestones, tap: (t) => { tappedAt = t; } };')(window, window.StrataBench, CustomEvent, kinds);
  return { sent, ...api };
}

const { sent, chose, milestones, tap } = load();
milestones({ selected: 'preselected' }, 1000);
chose(0);
assert.deepStrictEqual(sent, []);
milestones({ selected: 'other' }, 2000);  // changed without a tap
tap(3000);
milestones({ selected: 'other' }, 3100);  // a tap that changed nothing
assert.deepStrictEqual(sent, []);
milestones({ selected: 'field' }, 3300);
assert.deepStrictEqual(sent.splice(0), ['picked-item']);
chose(3);
assert.deepStrictEqual(sent.splice(0), ['opened-city']);
chose(6);
assert.deepStrictEqual(sent.splice(0), ['opened-compilation']);
milestones({ selected: '', compare: { on: false, available: true } }, 4000);
assert.deepStrictEqual(sent, []);
milestones({ selected: '', compare: { on: true } }, 4200);
assert.deepStrictEqual(sent.splice(0), ['compared-traces']);
chose(4);
milestones({ selected: '', compare: { on: true } }, 4400);
assert.deepStrictEqual(sent, []);

const bench = load(true);
bench.chose(3);
assert.deepStrictEqual(bench.sent, []);

console.log('ok   arcade milestones');
