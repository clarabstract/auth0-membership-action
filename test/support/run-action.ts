/**
 * Loads the Action as Auth0 gets it (the settings block filled in, evaluated
 * as CommonJS with no `require`) and runs a handler against a strict fake
 * `api`, which allows only what the contract does.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export type Json = Record<string, any>;
type Handler = (event: unknown, api: unknown) => Promise<void>;

export const FILE = new URL('../../membership-action.cjs', import.meta.url);
export const LOGIN = 'onExecutePostLogin';
export const CONTINUE = 'onContinuePostLogin';

/** The two values of the settings block. `settings` is JSON text, or whatever a test puts there. */
export interface Install {
  audience: string;
  settings: string;
}

export const source = () => readFileSync(FILE, 'utf8');

/** The file with its settings block filled in, as the contract's Usage says. */
export function filled({ audience, settings }: Install): string {
  let text = source();
  for (const [name, value] of [['MEMBERSHIP_AUDIENCE', audience], ['SETTINGS', settings]]) {
    const line = new RegExp(`^([ \\t]*const ${name} = )""(;[ \\t]*\\r?)$`, 'm');
    assert.ok(line.test(text), `the file has no line: const ${name} = "";`);
    text = text.replace(line, (_, start, end) => start + JSON.stringify(value) + end);
  }
  return text;
}

// What the running handler logs and does wrong. Handlers run one at a time.
let logs: string[] = [];
let violations: string[] = [];

const actionConsole = new Proxy({} as Json, {
  get: (_, key) =>
    key === 'log'
      ? (...args: unknown[]) => void logs.push(args.map(String).join(' '))
      : () => void violations.push(`console.${String(key)}`),
});

// Kept from run to run, as Auth0 may keep a warm Action, so that anything it wrongly keeps shows.
const loaded = new Map<string, Record<string, Handler>>();

/** The exports of the file, filled in, or as the package has it when `install` is left out. */
export function load(install?: Install): Record<string, Handler> {
  const key = JSON.stringify(install ?? null);
  let exported = loaded.get(key);
  if (!exported) {
    const module = { exports: {} as Record<string, Handler> };
    const body = new Function('module', 'exports', 'require', 'console', install ? filled(install) : source());
    body(module, module.exports, undefined, actionConsole);
    loaded.set(key, (exported = module.exports));
  }
  return exported;
}

export interface Outcome {
  claims: Json;
  denials: string[];
  renders: [string, Json][];
  logs: string[];
}

export interface RunOptions {
  install?: Install;
  canRedirect?: boolean;
  /** Replaces members of the fake `api`, to make them throw. */
  api?: { accessToken?: Json; access?: Json; prompt?: Json; redirect?: Json };
}

export async function run(name: string, event: unknown, { install, canRedirect = true, api: over = {} }: RunOptions = {}): Promise<Outcome> {
  const claims: Json = {};
  const denials: string[] = [];
  const renders: [string, Json][] = [];
  logs = [];
  violations = [];
  const only = (path: string, members: Json) =>
    new Proxy(members, {
      get(target, key) {
        if (typeof key === 'string' && Object.hasOwn(target, key)) return target[key];
        // Kept too, because the handler may catch what is thrown here.
        violations.push(`${path}.${String(key)}`);
        throw new Error(`used ${path}.${String(key)}`);
      },
    });
  const takes = (what: string, count: number, args: unknown[]) => {
    if (args.length !== count) violations.push(`${what} with ${args.length} arguments`);
  };
  const members: Json = {
    accessToken: only('api.accessToken', {
      setCustomClaim: (...args: [string, unknown]) => {
        takes('setCustomClaim', 2, args);
        over.accessToken?.setCustomClaim?.(...args);
        claims[args[0]] = structuredClone(args[1]);
      },
    }),
    access: only('api.access', {
      deny: (...args: [string]) => {
        takes('deny', 1, args);
        denials.push(args[0]);
        over.access?.deny?.(...args);
      },
    }),
  };
  // The continue handler never shows a form.
  if (name === LOGIN) {
    members.prompt = only('api.prompt', {
      render: (...args: [string, Json]) => {
        takes('render', 2, args);
        over.prompt?.render?.(...args);
        renders.push(args);
      },
    });
    members.redirect = only('api.redirect', { canRedirect: over.redirect?.canRedirect ?? (() => canRedirect) });
  }
  const handler = load(install)[name];
  assert.equal(typeof handler, 'function', `no export ${name}`);
  try {
    await handler(event, only('api', members));
  } finally {
    assert.deepEqual(violations, [], 'the handler used something the contract does not allow');
  }
  return { claims, denials, renders, logs: [...logs] };
}
