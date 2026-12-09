// node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const P = createRequire(import.meta.url)('../browser-extension/src/parse.js');

test('finds calls in code blocks, in order, with braces inside strings', () => {
  const blocks = [
    '{"name": "read_file", "arguments": {"path": "src/main.rs"}}',
    '{"name":"edit_file","arguments":{"path":"a.rs","old_string":"fn x() {","new_string":"fn y() {"}}\n{"name":"run_command","arguments":{"command":"cargo test"}}',
  ];
  const calls = P.extractCalls(blocks);
  assert.deepEqual(calls.map((c) => c.name), ['read_file', 'edit_file', 'run_command']);
  assert.equal(calls[1].arguments.old_string, 'fn x() {');
});

test('ignores JSON that is not a call to a known tool', () => {
  const calls = P.extractCalls(['{"name": "Alice", "age": 3}', '{"dependencies": {"x": "1"}}', 'no json here']);
  assert.equal(calls.length, 0);
});

test('repairs real newlines inside strings', () => {
  const raw = '{"name": "write_file", "arguments": {"path": "a.py", "content": "def f():\n\treturn 1\n"}}';
  const [call] = P.extractCalls([raw]);
  assert.equal(call.arguments.content, 'def f():\n\treturn 1\n');
});

test('reports a broken call instead of skipping it', () => {
  const [call] = P.extractCalls(['{"name": "write_file", "arguments": {"path": "a", "content": "say "hi""}}']);
  assert.equal(call.name, 'write_file');
  assert.match(call.error, /not valid JSON/);
});

test('accepts common shape variants', () => {
  const calls = P.extractCalls([
    '{"tool": "list_files", "args": {"depth": 1}}',
    '{"name": "search", "arguments": "{\\"pattern\\": \\"TODO\\"}"}',
  ]);
  assert.deepEqual(calls.map((c) => c.arguments), [{ depth: 1 }, { pattern: 'TODO' }]);
});

test('only accepts names the server lists when given', () => {
  const calls = P.extractCalls(['{"name":"open_file","arguments":{"path":"a"}}'], new Set(['read_file']));
  assert.equal(calls.length, 0);
});

test('formats results with safe fences and a shared size budget', () => {
  const text = P.formatResults(
    [
      { name: 'read_file', arguments: { path: 'README.md' }, ok: true, text: 'has ``` fences ````' },
      { name: 'run_command', arguments: { command: 'make' }, ok: false, text: 'x'.repeat(50000) },
    ],
    6000
  );
  assert.match(text, /^\[tether\] 2 tool results/);
  assert.match(text, /### 1\. read_file README\.md → ok\n`````\n/);
  assert.match(text, /### 2\. run_command make → ERROR/);
  assert.match(text, /characters cut to fit/);
  assert.ok(text.length < 7000, `length ${text.length}`);
  assert.ok(text.includes('has ``` fences ````'), 'small result kept whole');
});

test('budgets give small results everything', () => {
  assert.deepEqual(P.budgets([10, 1000, 20], 300), [10, 270, 20]);
});
