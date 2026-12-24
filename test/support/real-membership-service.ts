import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Json } from './run-action.ts';

const SIBLING = path.resolve(import.meta.dirname, '../../../membership-service');
const DATA = path.resolve(import.meta.dirname, '../../.data');

/** Why the real service can't be run here, or false when it can. */
export const cannotRun = existsSync(path.join(SIBLING, 'node_modules')) ? false : 'membership-service is not installed beside this package';

/**
 * Runs the last committed membership service on a Postgres of its own,
 * through its own test support. It runs from a copy in this package, because
 * its support writes a data folder next to itself and its working files may
 * be half edited. Its installed packages are linked, not copied.
 */
export async function startRealMembershipService() {
  mkdirSync(DATA, { recursive: true });
  const copy = mkdtempSync(path.join(DATA, 'membership-service-'));
  const packages = path.join(copy, 'node_modules');
  const removeCopy = () => {
    // Takes off the link alone, first: what it leads to isn't ours to delete.
    rmdirSync(packages);
    rmSync(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  const files = execFileSync('git', ['-C', SIBLING, 'archive', '--format=tar', 'HEAD'], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-'], { cwd: copy, input: files });
  symlinkSync(path.join(SIBLING, 'node_modules'), packages, 'junction');

  const load = (file: string): Promise<Json> => import(pathToFileURL(path.join(copy, 'test/support', file)).href);
  const { startPostgres } = await load('postgres-server.ts');
  const { startMembership } = await load('membership.ts');
  const { setUp, WISHLIST } = await load('scenario.ts');
  const postgres = await startPostgres();
  const membership = await startMembership(postgres.owner);
  return {
    address: membership.address as string,
    /** A token as Auth0 would give the Action's own client. */
    actionToken: (): Promise<string> => membership.token('action'),
    /** A service people can be let into, and short ways for its owner to do so. */
    scenario: (await setUp(membership)) as Json,
    serviceAudience: WISHLIST as string,
    async close() {
      await membership.close();
      await postgres.stop();
      removeCopy();
    },
  };
}
