import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export type Json = Record<string, any>;
type Handler = (event: unknown, api: unknown) => Promise<void>;
export const FILE = new URL('../../membership-action.cjs', import.meta.url);
export const action = createRequire(import.meta.url)(fileURLToPath(FILE)) as Record<string, Handler>;
export const LOGIN = 'onExecutePostLogin';
export const CONTINUE = 'onContinuePostLogin';
export const EXCHANGE = 'onExecuteCredentialsExchange';

/** Auth0's `api.cache`, without its limits. */
export function fakeCache() {
  const entries = new Map<string, { value: string; ttl: number }>();
  return {
    entries,
    get: (key: string) => entries.get(key),
    set: (key: string, value: string, { ttl }: { ttl: number }) => {
      entries.set(key, { value, ttl });
      return { type: 'success' };
    },
    delete: (key: string) => void entries.delete(key),
  };
}

/** Runs a handler with an `api` that has only the calls the contract allows, and keeps what it logs. */
export async function run(name: string, event: unknown, { cache = fakeCache() as Json, canRedirect = true, api: over = {} as Json } = {}) {
  const claims: Json = {};
  const denials: string[][] = [];
  const renders: unknown[][] = [];
  const logs: string[] = [];
  const only = (path: string, members: Json) =>
    new Proxy(members, {
      get(target, key) {
        assert.ok(Object.hasOwn(target, key), `used ${path}.${String(key)}`);
        return target[key as string];
      },
    });
  const api = only('api', {
    accessToken: only('api.accessToken', { setCustomClaim: (claim: string, value: unknown) => void (claims[claim] = value), ...over.accessToken }),
    access: only('api.access', { deny: (...args: string[]) => void denials.push(args) }),
    prompt: only('api.prompt', { render: (...args: unknown[]) => void renders.push(args), ...over.prompt }),
    redirect: only('api.redirect', { canRedirect: () => canRedirect, ...over.redirect }),
    cache,
  });
  const log = console.log;
  console.log = (...args: unknown[]) => void logs.push(args.join(' '));
  try {
    await action[name](event, api);
  } finally {
    console.log = log;
  }
  return { claims, denials, renders, logs };
}
