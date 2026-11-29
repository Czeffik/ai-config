import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fixtureSha256, runTrial } from './live.ts';

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const repo = resolve(import.meta.dirname, '../../..');

function fakeClients(t: TestContext, events: unknown[] = []) {
  const base = mkdtempSync(join(tmpdir(), 'research-client-test-'));
  const program = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
if (process.argv[2] === '--version') { console.log('fixture-cli 1'); process.exit(0); }
const run = path.resolve('..');
fs.writeFileSync(path.join(run, 'received.json'), JSON.stringify({
  args: process.argv.slice(2), prompt: fs.readFileSync(0, 'utf8'),
}));
if (process.argv.includes('-o')) fs.writeFileSync(process.argv[process.argv.indexOf('-o') + 1], 'Fixture answer');
for (const event of ${JSON.stringify(events)}) console.log(JSON.stringify(event));
`;
  for (const client of ['codex', 'claude']) writeFileSync(join(base, client), program, { mode: 0o700 });
  const original = process.env.PATH;
  process.env.PATH = base + delimiter + original;
  t.after(() => {
    process.env.PATH = original;
    rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('a named Codex provider gets the selected model, effort and isolated recommendation arm', async t => {
  // Given another provider with a candidate recommendation for the same skill.
  const base = fakeClients(t);
  const settings = json(join(repo, 'config/models.json'));
  settings.providers.fixture = { standard: 'test-worker' };
  const recommendations = settings.skills['research-topic'].recommendations;
  recommendations.fixture = { ...recommendations.openai };
  const modelsConfig = join(base, 'models.json');
  writeFileSync(modelsConfig, JSON.stringify(settings));

  // When two arms are prepared in new workspaces and executed through the client.
  for (const recommendation of ['present', 'absent'] as const) {
    const dir = await runTrial({ scenario: 'routing', provider: 'fixture', model: 'lead', effort: 'high',
      recommendation, modelsConfig, runDir: join(base, recommendation) });

    // Then the observed invocation and applied role configuration match the request.
    const meta = json(join(dir, 'run.json'));
    assert.equal(meta.exit_code, 0, meta.error);
    assert.equal(meta.client, 'fixture-cli 1');
    assert.equal(meta.requested_child_effort, 'high');
    const received = json(join(dir, 'received.json'));
    assert(received.args.includes('model_provider="fixture"'));
    assert(received.args.includes('model_reasoning_effort="high"'));
    assert.match(received.prompt, /wysiłkiem high\./);
    assert.match(received.prompt, /modeli to fixture\./);
    const copied = json(join(dir, 'project/config/models.json'));
    assert.equal(copied.defaults.selection, 'recommended');
    assert.equal('fixture' in copied.skills['research-topic'].recommendations, recommendation === 'present');
    assert('openai' in copied.skills['research-topic'].recommendations);
    assert.equal(fixtureSha256(dir), meta.fixture_sha256);
    assert(existsSync(join(dir, 'project/.agents/skills/research-topic/SKILL.md')));
  }
  assert.deepEqual(json(modelsConfig), settings);
});

test('Claude reads the project skill and reports a final answer through its event stream', async t => {
  // Given a native Claude result event.
  const base = fakeClients(t, [{ type: 'result', subtype: 'success', result: 'Fixture report' }]);
  // When the configured Anthropic client receives the same-model cost task.
  const dir = await runTrial({ scenario: 'cost', provider: 'anthropic', model: 'candidate', runDir: join(base, 'raw') });
  // Then the read-only tool allowlist, skill syntax, default child effort and answer are preserved.
  const received = json(join(dir, 'received.json'));
  assert.equal(json(join(dir, 'run.json')).exit_code, 0);
  assert.match(received.prompt, /\/research-topic/);
  assert.match(received.prompt, /wysiłkiem medium\./);
  assert.equal(received.args[received.args.indexOf('--tools') + 1], 'Read,Glob,Grep,Skill,Agent');
  assert(existsSync(join(dir, 'project/.claude/skills/research-topic/SKILL.md')));
  assert.equal(readFileSync(join(dir, 'answer.txt'), 'utf8'), 'Fixture report');
});

test('a failed provider attempt retains trace, metadata and exact standalone researcher inputs', async t => {
  // Given a structured client error and a role test that only supplies two records.
  const base = fakeClients(t, [{ type: 'result', subtype: 'error_during_execution', is_error: true }]);
  // When the client exits successfully but reports a failed request.
  const dir = await runTrial({ scenario: 'extraction', model: 'candidate', provider: 'anthropic', runDir: join(base, 'raw') });
  // Then the recorded trial fails and its raw evidence stays available for accounting.
  const meta = json(join(dir, 'run.json'));
  assert.notEqual(meta.exit_code, 0);
  assert.match(meta.error, /error_during_execution/);
  assert(existsSync(join(dir, 'trace.jsonl')));
  assert(existsSync(join(dir, 'stderr.log')));
  assert(!existsSync(join(dir, 'project/skills')));
  const prompt = readFileSync(join(dir, 'prompt.txt'), 'utf8');
  assert(prompt.indexOf('fi.txt\n') >= 0);
  assert(prompt.indexOf('sv.txt\n') > prompt.indexOf('fi.txt\n'));
});

test('missing candidate recommendations stop execution before invoking the provider', async t => {
  // Given an Anthropic configuration without a candidate recommendation.
  const base = fakeClients(t);
  const modelsConfig = join(base, 'settings.json');
  const config = json(join(repo, 'config/models.json'));
  delete config.skills['research-topic'].recommendations.anthropic;
  writeFileSync(modelsConfig, JSON.stringify(config));
  // When a paired trial requests that candidate.
  const dir = await runTrial({ scenario: 'routing', provider: 'anthropic', model: 'lead',
    recommendation: 'present', modelsConfig, runDir: join(base, 'raw') });
  // Then the attempted setup is recorded without a client call.
  assert.match(json(join(dir, 'run.json')).error, /--models-config/);
  assert(!existsSync(join(dir, 'received.json')));
});

test('equivalent workspaces share fingerprints and cannot be overwritten by a retry', async t => {
  // Given a case prepared in two independent workspaces.
  const base = fakeClients(t);
  const options = { scenario: 'coverage', model: 'test', runDir: join(base, 'first') };
  const first = await runTrial(options);
  const second = await runTrial({ ...options, runDir: join(base, 'second') });
  // When the captured inputs are compared across directories.
  assert.equal(fixtureSha256(first), fixtureSha256(second));
  // Then a change outside the tested skill changes the digest, and a repeat keeps the original run.
  writeFileSync(join(second, 'project/rules/review.md'), 'Replacement rule');
  assert.notEqual(fixtureSha256(first), fixtureSha256(second));
  const original = readFileSync(join(first, 'run.json'));
  await assert.rejects(runTrial(options), /EEXIST/);
  assert.deepEqual(readFileSync(join(first, 'run.json')), original);
});

test('a provider can use its own reasoning default and both comparison arms request traceable review evidence', async t => {
  // Given a model whose endpoint does not support explicit reasoning effort.
  const base = fakeClients(t);
  for (const recommendation of ['present', 'absent'] as const) {
    // When running the same routing task in either condition.
    const dir = await runTrial({ scenario: 'routing', model: 'candidate', effort: 'default',
      recommendation, runDir: join(base, recommendation) });
    // Then no effort is forced and the reviewer gets the same evidence format in Polish.
    const received = json(join(dir, 'received.json'));
    assert(!received.args.some((arg: string) => arg.includes('model_reasoning_effort')));
    assert.match(received.prompt, /wysiłkiem domyślnym/);
    assert.match(received.prompt, /cytowania z obu źródeł w formacie ścieżka:wiersz/);
    assert.equal(json(join(dir, 'run.json')).requested_child_effort, null);
  }
});
