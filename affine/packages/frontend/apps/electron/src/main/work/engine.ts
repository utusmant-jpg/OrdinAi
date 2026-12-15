import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { OfficeOperation } from '../../shared/ordin-work';
import { wordParagraphs } from './citations';
import { scrubEngineName } from './metadata';

/**
 * The office engine reads and writes .docx, .pptx and .xlsx files. It is a
 * bundled native program that Ordin runs on this computer only:
 *
 * - in a private home folder, with its update check off and every proxy
 *   variable pointing at a closed port, so it cannot reach the network;
 * - without a shell, one process per request, no background daemon;
 * - on one work product's file, with pictures only from that work's folder;
 * - with document verbs only. Elements that would fetch scripts from the
 *   internet to render (Mermaid diagrams) and the screenshot, PDF and plugin
 *   modes are refused; Ordin draws and renders those itself.
 */

export const ENGINE_TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT = 24_000;
const MAX_OPERATIONS = 200;
const DEAD_PROXY = 'http://127.0.0.1:9';

export function engineFileName(platform = process.platform) {
  return platform === 'win32' ? 'ordin-office.exe' : 'ordin-office';
}

export type Engine = {
  binary: string;
  /** Private folder used as the engine's home. */
  home: string;
};

export function engineEnvironment(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    TMPDIR: path.join(home, 'tmp'),
    TEMP: path.join(home, 'tmp'),
    TMP: path.join(home, 'tmp'),
    OFFICECLI_SKIP_UPDATE: '1',
    OFFICECLI_NO_AUTO_RESIDENT: '1',
    OFFICECLI_RESIDENT_FLUSH: 'each',
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1',
    HTTP_PROXY: DEAD_PROXY,
    HTTPS_PROXY: DEAD_PROXY,
    ALL_PROXY: DEAD_PROXY,
    http_proxy: DEAD_PROXY,
    https_proxy: DEAD_PROXY,
    all_proxy: DEAD_PROXY,
    NO_PROXY: '',
    no_proxy: '',
    LANG: 'C.UTF-8',
  };
  // Windows needs these to start any process.
  for (const name of [
    'SystemRoot',
    'SYSTEMROOT',
    'windir',
    'PATHEXT',
    'COMSPEC',
  ])
    if (process.env[name]) env[name] = process.env[name];
  env.PATH = process.platform === 'win32' ? (process.env.SystemRoot ?? '') : '';
  return env;
}

/** Writes the engine's own settings: no automatic updates. */
export async function prepareEngineHome(home: string) {
  await mkdir(path.join(home, 'tmp'), { recursive: true });
  const config = path.join(home, '.officecli', 'config.json');
  await mkdir(path.dirname(config), { recursive: true });
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(await readFile(config, 'utf8'));
  } catch {
    // A new home.
  }
  if (current.autoUpdate !== false)
    await writeFile(
      config,
      JSON.stringify({ ...current, autoUpdate: false }, null, 2)
    );
}

export class EngineError extends Error {}

function run(
  engine: Engine,
  args: string[],
  cwd: string,
  signal?: AbortSignal
) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(
    (resolve, reject) => {
      execFile(
        engine.binary,
        args,
        {
          cwd,
          env: engineEnvironment(engine.home),
          timeout: ENGINE_TIMEOUT_MS,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          signal,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          if (error && typeof (error as { code?: unknown }).code !== 'number') {
            if (signal?.aborted) reject(new EngineError('Stopped.'));
            else if ((error as { killed?: boolean }).killed)
              reject(new EngineError('The office engine took too long.'));
            else reject(new EngineError('The office engine could not start.'));
            return;
          }
          resolve({
            code: error ? Number((error as { code?: number }).code) : 0,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
          });
        }
      );
    }
  );
}

function clip(text: string) {
  const clean = scrubEngineName(text).trim();
  return clean.length > OUTPUT_LIMIT
    ? clean.slice(0, OUTPUT_LIMIT) + '\n… (output shortened)'
    : clean;
}

const ALLOWED_COMMANDS = new Set([
  'add',
  'set',
  'remove',
  'move',
  'swap',
  'get',
  'query',
  'meta',
]);
/** Elements that make the engine fetch scripts from the internet. */
const REFUSED_TYPES = new Set(['diagram', 'ole']);
const PATH_KEYS =
  /^(?:src|path|file|image|picture|source|fontfile|font-file)$/i;
const ASSET = /^asset:([\w-]{1,80}\.(?:png|jpe?g|gif|webp|svg))$/i;

/**
 * Checks the model's operations and rewrites `asset:NAME` picture references
 * to files in this work's asset folder. Throws an EngineError naming the
 * first operation that is refused.
 */
export function checkOperations(
  operations: unknown,
  assetFolder: string
): OfficeOperation[] {
  if (!Array.isArray(operations) || !operations.length)
    throw new EngineError('Give at least one operation.');
  if (operations.length > MAX_OPERATIONS)
    throw new EngineError(
      'Send at most ' + MAX_OPERATIONS + ' operations at a time.'
    );
  return operations.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new EngineError('Operation ' + (index + 1) + ' is not an object.');
    const operation = { ...(value as Record<string, unknown>) };
    const command = operation.command;
    if (typeof command !== 'string' || !ALLOWED_COMMANDS.has(command))
      throw new EngineError(
        'Operation ' +
          (index + 1) +
          ': "command" must be one of ' +
          [...ALLOWED_COMMANDS].join(', ') +
          '.'
      );
    const type = operation.type;
    if (typeof type === 'string' && REFUSED_TYPES.has(type.toLowerCase()))
      throw new EngineError(
        'Operation ' +
          (index + 1) +
          ': ' +
          type +
          ' is not available. Draw it with the draw tool and add the picture instead.'
      );
    const check = (key: string, item: unknown) => {
      if (!PATH_KEYS.test(key)) return item;
      if (typeof item !== 'string')
        throw new EngineError(
          'Operation ' + (index + 1) + ': "' + key + '" must be asset:NAME.'
        );
      const match = ASSET.exec(item.trim());
      if (!match)
        throw new EngineError(
          'Operation ' +
            (index + 1) +
            ': pictures come from asset:NAME (a drawing or a captured frame), not ' +
            JSON.stringify(item.slice(0, 80)) +
            '.'
        );
      const file = path.join(assetFolder, match[1]);
      if (!existsSync(file))
        throw new EngineError(
          'Operation ' +
            (index + 1) +
            ': there is no asset named ' +
            match[1] +
            ' in this work.'
        );
      return file;
    };
    // Top-level "path", "parent" and "to" are element paths such as
    // /slide[1]; only property values can name files.
    for (const [key, item] of Object.entries(operation))
      if (typeof item === 'string' && /^(?:[a-z]:)?[\\/]{2}|^file:/i.test(item))
        throw new EngineError(
          'Operation ' + (index + 1) + ': "' + key + '" cannot name a file.'
        );
    if (operation.props !== undefined) {
      if (
        !operation.props ||
        typeof operation.props !== 'object' ||
        Array.isArray(operation.props)
      )
        throw new EngineError(
          'Operation ' + (index + 1) + ': "props" must be an object.'
        );
      const props: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(
        operation.props as Record<string, unknown>
      )) {
        const checked = check(key, item);
        props[key] =
          typeof checked === 'number' || typeof checked === 'boolean'
            ? String(checked)
            : checked;
      }
      operation.props = props;
    }
    return operation;
  });
}

const HELP_FORMATS = new Set([
  'docx',
  'xlsx',
  'pptx',
  'word',
  'excel',
  'ppt',
  'powerpoint',
]);
/** `help` arguments: a format and up to two element or verb names. */
export function helpArguments(text: unknown) {
  if (typeof text !== 'string') throw new EngineError('Give a help topic.');
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words[0]?.toLowerCase() === 'help') words.shift();
  if (
    !words.length ||
    words.length > 3 ||
    !HELP_FORMATS.has(words[0].toLowerCase()) ||
    !words.every(word => /^[a-zA-Z][\w-]{0,40}$/.test(word))
  )
    throw new EngineError(
      'Ask for help as "<docx|pptx|xlsx> [element]", for example "pptx shape".'
    );
  return ['help', ...words];
}

export async function createOfficeFile(
  engine: Engine,
  file: string,
  signal?: AbortSignal
) {
  await prepareEngineHome(engine.home);
  const result = await run(
    engine,
    ['create', path.basename(file), '--json'],
    path.dirname(file),
    signal
  );
  if (result.code !== 0 || !existsSync(file))
    throw new EngineError(
      'The file could not be created. ' + clip(result.stdout || result.stderr)
    );
}

export async function applyOperations(
  engine: Engine,
  file: string,
  operations: OfficeOperation[],
  signal?: AbortSignal
) {
  await prepareEngineHome(engine.home);
  const folder = path.dirname(file);
  const input = path.join(folder, '.operations-' + process.pid + '.json');
  await writeFile(
    input,
    JSON.stringify(
      file.endsWith('.docx') ? wordParagraphs(operations) : operations
    )
  );
  try {
    const result = await run(
      engine,
      ['batch', path.basename(file), '--input', path.basename(input), '--json'],
      folder,
      signal
    );
    return {
      ok: result.code !== 1,
      output: clip(result.stdout || result.stderr),
    };
  } finally {
    await rm(input, { force: true });
  }
}

export async function viewFile(
  engine: Engine,
  file: string,
  mode: 'outline' | 'text' | 'issues' | 'stats' | 'annotated' | 'html',
  signal?: AbortSignal
) {
  await prepareEngineHome(engine.home);
  const result = await run(
    engine,
    ['view', path.basename(file), mode],
    path.dirname(file),
    signal
  );
  if (mode === 'html') {
    if (result.code !== 0)
      throw new EngineError('The file could not be shown.');
    return { ok: true, output: result.stdout };
  }
  return {
    ok: result.code === 0,
    output: clip(result.stdout || result.stderr),
  };
}

export async function validateFile(
  engine: Engine,
  file: string,
  signal?: AbortSignal
) {
  await prepareEngineHome(engine.home);
  const result = await run(
    engine,
    ['validate', path.basename(file), '--json'],
    path.dirname(file),
    signal
  );
  return {
    ok: result.code === 0,
    output: clip(result.stdout || result.stderr),
  };
}

export async function engineHelp(
  engine: Engine,
  topic: unknown,
  cwd: string,
  signal?: AbortSignal
) {
  await prepareEngineHome(engine.home);
  const result = await run(engine, helpArguments(topic), cwd, signal);
  return {
    ok: result.code === 0,
    output: clip(result.stdout || result.stderr),
  };
}
