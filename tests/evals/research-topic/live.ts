/** Run one participant in an isolated fixture and preserve its raw evidence. */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';

const suite = import.meta.dirname;
const repo = resolve(suite, '../../..');
type Scenario = { prompt: string; inlineSources?: boolean; paired?: boolean; reviewReceipt?: boolean };
export const cases: Record<string, Scenario> = JSON.parse(readFileSync(join(suite, 'cases.json'), 'utf8'));

type Condition = 'present' | 'absent';
export type TrialOptions = {
  scenario: string;
  model: string;
  provider?: string;
  client?: string;
  effort?: string;
  recommendation?: Condition;
  modelsConfig?: string;
  runDir?: string;
};
type ModelConfig = {
  providers: Record<string, Record<string, string | { model: string; effort?: string }>>;
  defaults: Record<string, string>;
  skills: Record<string, { recommendations?: Record<string, Record<string, string>> }>;
};

export function routingConfig(config: ModelConfig, provider: string, condition: Condition): ModelConfig {
  const tiers = config.providers[provider];
  if (!tiers) throw new Error(`No tier mapping for provider ${provider}`);
  const copy = structuredClone(config);
  copy.defaults.selection = 'recommended';
  const recommendations = copy.skills['research-topic'].recommendations ?? {};
  if (condition === 'absent') {
    delete recommendations[provider];
    return copy;
  }
  const assignment = recommendations[provider];
  if (!assignment?.scope?.trim()) {
    throw new Error(`Supply a scoped research-topic recommendation for ${provider} with --models-config`);
  }
  for (const role of ['language_researcher', 'source_reviewer']) {
    const tier = assignment[role];
    if (tier === 'inherit' || tier === 'session') continue;
    const choice = tiers[tier];
    const model = typeof choice === 'string' ? choice : choice?.model;
    if (!model?.trim()) throw new Error(`No model for recommended ${role} tier ${tier} on ${provider}`);
  }
  return copy;
}

type Invocation = { provider: string; model: string; effort?: string; directory: string };
type Client = {
  catalog: string;
  invocation: string;
  provider?: string;
  args: (options: Invocation) => string[];
  finish?: (directory: string) => void;
};

function claudeAnswer(directory: string) {
  const lines = readFileSync(join(directory, 'trace.jsonl'), 'utf8').trimEnd().split('\n');
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].trim()) continue;
    const event = JSON.parse(lines[index]);
    if (event.type !== 'result') continue;
    if (typeof event.result === 'string') writeFileSync(join(directory, 'answer.txt'), event.result);
    if (event.is_error || event.subtype !== 'success') {
      throw new Error(`Claude Code returned ${event.subtype}; see trace.jsonl`);
    }
    return;
  }
  throw new Error('Claude Code did not return a result event');
}

export const clients: Record<string, Client> = {
  codex: {
    catalog: '.agents', invocation: '$research-topic',
    args: ({ directory, provider, model, effort }) => [
      'exec', '--sandbox', 'read-only', '--json', '--model', model, '--cd', join(directory, 'project'),
      '-o', join(directory, 'answer.txt'), '-c', `model_provider=${JSON.stringify(provider)}`,
      ...(effort ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : []), '-',
    ],
  },
  claude: {
    catalog: '.claude', invocation: '/research-topic', provider: 'anthropic',
    args: ({ model, effort }) => {
      const tools = 'Read,Glob,Grep,Skill,Agent';
      return ['--print', '--verbose', '--output-format', 'stream-json', '--model', model,
        '--setting-sources', 'project', '--tools', tools, '--allowedTools', tools,
        '--permission-mode', 'dontAsk', '--strict-mcp-config', '--disallowedTools', 'mcp__*',
        ...(effort ? ['--effort', effort] : [])];
    },
    finish: claudeAnswer,
  },
};

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const fileHash = (path: string) => hash(readFileSync(path));

// Preserve the manifest encoding used by the archived Python runner.
function asciiJson(value: unknown, indent?: number) {
  return JSON.stringify(value, null, indent).replace(/[\u007f-\uffff]/g, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function fixtureSha256(directory: string): string {
  const work = realpathSync(join(directory, 'project'));
  if (!existsSync(join(work, 'sources'))) throw new Error('Missing source collection for the fixture digest');
  const entries = [['prompt.txt', 'file', fileHash(join(directory, 'prompt.txt'))]];
  function visit(name: string) {
    const path = join(work, name);
    const entry = lstatSync(path);
    const key = 'project/' + name.split(sep).join('/');
    if (entry.isSymbolicLink()) {
      const target = relative(work, realpathSync(path));
      if (target === '..' || target.startsWith('..' + sep)) throw new Error(`Link escapes fixture: ${key}`);
      entries.push([key, 'link', target.split(sep).join('/')]);
    } else if (entry.isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(join(name, child));
    } else if (entry.isFile()) {
      entries.push([key, 'file', fileHash(path)]);
    }
  }
  for (const entry of readdirSync(work).sort()) if (entry !== '.git') visit(entry);
  return hash(asciiJson(entries));
}

function prepare(options: TrialOptions, scenario: Scenario, client: Client, provider: string, directory: string) {
  const work = join(directory, 'project');
  mkdirSync(work);
  execFileSync('git', ['init', '--quiet', work], { stdio: ['ignore', 'ignore', 'pipe'] });
  cpSync(join(suite, 'sources'), join(work, 'sources'), { recursive: true, dereference: true });
  const files = readdirSync(join(work, 'sources')).filter(name => name.endsWith('.txt')).sort()
    .map(name => 'sources/' + name);
  const childEffort = options.effort === 'default' ? 'domyślnym' : options.effort ?? 'medium';
  let prompt = scenario.prompt.replaceAll('{child_effort}', childEffort);
  if (scenario.reviewReceipt) {
    prompt += ' Poproś recenzenta, aby w swojej opinii wskazał sprawdzony wniosek szkicu i odpowiadające mu cytowania z obu źródeł w formacie ścieżka:wiersz. Po istotnej poprawce poproś o potwierdzenie sprawdzenia poprawionego wniosku przed publikacją.';
  }
  if (scenario.inlineSources) {
    for (const name of files) {
      prompt += '\n\n' + basename(name) + '\n' + readFileSync(join(work, name), 'utf8').trimEnd();
    }
  } else {
    for (const name of ['rules', 'config', 'skills']) {
      cpSync(join(repo, name), join(work, name), { recursive: true, dereference: true });
    }
    const settings = join(work, 'config/models.json');
    if (options.modelsConfig) copyFileSync(options.modelsConfig, settings);
    if (options.recommendation) {
      const config = routingConfig(JSON.parse(readFileSync(settings, 'utf8')), provider, options.recommendation);
      writeFileSync(settings, asciiJson(config, 2) + '\n');
      if (provider !== 'openai') prompt += ` Klucz aktywnego dostawcy w konfiguracji modeli to ${provider}.`;
    }
    const catalog = join(work, client.catalog, 'skills');
    mkdirSync(catalog, { recursive: true });
    for (const name of readdirSync(join(work, 'skills'))) {
      const skill = join(work, 'skills', name);
      if (existsSync(join(skill, 'SKILL.md')) && readFileSync(join(skill, 'SKILL.md'), 'utf8').trim()) {
        symlinkSync(skill, join(catalog, name), 'dir');
      }
    }
    prompt = prompt.replaceAll('$research-topic', client.invocation);
    files.push('config/agent-tiers.md', 'config/models.json', 'skills/research-topic/SKILL.md');
  }
  writeFileSync(join(directory, 'prompt.txt'), prompt);
  const hashes: Record<string, string> = { 'prompt.txt': hash(prompt) };
  for (const name of files) hashes[name] = fileHash(join(work, name));
  return { sha256: hashes, fixture_sha256: fixtureSha256(directory) };
}

async function callClient(command: string, args: string[], directory: string): Promise<number> {
  const files: number[] = [];
  try {
    files.push(openSync(join(directory, 'prompt.txt'), 'r'));
    files.push(openSync(join(directory, 'trace.jsonl'), 'w'));
    files.push(openSync(join(directory, 'stderr.log'), 'w'));
    const child = spawn(command, args, { cwd: join(directory, 'project'), stdio: files });
    const [status, signal] = await once(child, 'close');
    if (signal) throw new Error(`${command} ended with signal ${signal}`);
    return status ?? 1;
  } finally {
    for (const file of files) closeSync(file);
  }
}

export async function runTrial(options: TrialOptions): Promise<string> {
  const scenario = Object.hasOwn(cases, options.scenario) && cases[options.scenario];
  if (!scenario) throw new Error(`Unknown scenario: ${options.scenario}`);
  if (!options.model?.trim()) throw new Error('Select a model for a live trial');
  const provider = options.provider ?? 'openai';
  const command = options.client ?? (provider === 'anthropic' ? 'claude' : 'codex');
  if (!Object.hasOwn(clients, command)) throw new Error(`Unknown client: ${command}`);
  const client = clients[command];
  if (client.provider && client.provider !== provider) throw new Error(`Use provider ${client.provider} with ${command}`);
  if (!!scenario.paired !== !!options.recommendation ||
      (options.recommendation && !['present', 'absent'].includes(options.recommendation))) {
    throw new Error('Supply a present/absent recommendation condition only for paired scenarios');
  }
  const directory = options.runDir ? resolve(options.runDir) : mkdtempSync(join(tmpdir(), 'research-eval-'));
  if (options.runDir) mkdirSync(directory, { mode: 0o700 });
  const start = performance.now();
  const effort = options.effort === 'default' ? undefined : options.effort;
  const metadata = {
    trial_id: randomUUID(),
    case: options.scenario, provider, client_kind: command, requested_model: options.model,
    requested_effort: effort ?? null, recommendation: options.recommendation ?? null,
    requested_child_effort: scenario.prompt.includes('{child_effort}') && options.effort !== 'default' ? effort ?? 'medium' : null,
    started_at_utc: new Date().toISOString(), client: null as string | null, exit_code: 1,
  };
  try {
    Object.assign(metadata, prepare(options, scenario, client, provider, directory));
    // The executable can be missing or fail its version check before a trace starts.
    writeFileSync(join(directory, 'trace.jsonl'), '');
    writeFileSync(join(directory, 'stderr.log'), '');
    metadata.client = execFileSync(command, ['--version'], {
      cwd: join(directory, 'project'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const args = client.args({ directory, provider, model: options.model, effort });
    metadata.exit_code = await callClient(command, args, directory);
    client.finish?.(directory);
    if (metadata.exit_code) throw new Error(`${command} exited with status ${metadata.exit_code}; see stderr.log`);
  } catch (error) {
    metadata.exit_code ||= 1;
    Object.assign(metadata, { error: error instanceof Error ? error.message : String(error) });
  }
  const seconds = Math.round((performance.now() - start) / 10) / 100;
  writeFileSync(join(directory, 'run.json'), JSON.stringify({ ...metadata, seconds }, null, 2) + '\n');
  return directory;
}
