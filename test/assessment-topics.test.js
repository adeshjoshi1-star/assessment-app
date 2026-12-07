const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('assessment topic lists stay consistent and include the new checkmate topics', () => {
  const lists = ['server.js', 'public/form.html', 'public/tutor-view.html'].map(file => {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const match = source.match(/const TOPICS = (\{[\s\S]*?\n\s*\});/);
    assert.ok(match, `TOPICS exists in ${file}`);
    return JSON.parse(JSON.stringify(vm.runInNewContext(`(${match[1]})`)));
  });
  for (const topics of lists) {
    const index = topics.Beginner.indexOf('Checkmate Patterns');
    assert.deepEqual(topics.Beginner.slice(index + 1, index + 4), ['Back Rank Mate', 'Rookroller', 'Special moves']);
    assert.equal(new Set(topics.Beginner).size, topics.Beginner.length);
  }
  assert.deepEqual(lists[0], lists[1]);
  assert.deepEqual(lists[0], lists[2]);
});
