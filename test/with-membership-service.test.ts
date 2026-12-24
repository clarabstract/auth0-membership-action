import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { cannotRun, startRealMembershipService } from './support/real-membership-service.ts';
import { CONTINUE, fakeCache, LOGIN, run, type Json } from './support/run-action.ts';

// Every value here is made up.
const NAMESPACE = 'https://claims.example.test/';
const TENANT = 'https://fake-tenant.example.test';
const MEMBERSHIP = 'https://membership.example.test';
const FORM = 'ap_fakeForm123';

describe('with the real membership service', { skip: cannotRun }, () => {
  const realFetch = globalThis.fetch;
  const cache = fakeCache();
  let service: Awaited<ReturnType<typeof startRealMembershipService>>;
  let tokenRequests = 0;

  before(async () => {
    service = await startRealMembershipService();
    // Auth0's token address is stood in for here. Calls to the membership service go to the real one.
    globalThis.fetch = async (url, init) => {
      if (url === `${TENANT}/oauth/token`) {
        tokenRequests++;
        return Response.json({ access_token: await service.actionToken(), expires_in: 86400 });
      }
      return realFetch(String(url).replace(MEMBERSHIP, service.address), init);
    };
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await service?.close();
  });

  let count = 0;
  /** A login nobody has used, with an address of its own. */
  function newLogin(provider = 'google-oauth2', email = `person${++count}@example.test`): Json {
    const id = `fake-${++count}`;
    return { user_id: `${provider}|${id}`, email, email_verified: true, identities: [{ provider, user_id: id }] };
  }
  const eventFor = (user: Json, over: Json = {}): Json => ({
    secrets: {
      CLAIM_NAMESPACE: NAMESPACE,
      SERVICES: JSON.stringify([{ audience: service.serviceAudience }]),
      TOKEN_ISSUER: `${TENANT}/`,
      MEMBERSHIP_SERVICE_URL: MEMBERSHIP,
      MEMBERSHIP_AUDIENCE: `${MEMBERSHIP}/mcp`,
      MEMBERSHIP_CLIENT_ID: 'fake-membership-client',
      MEMBERSHIP_CLIENT_SECRET: 'fake-client-secret',
      CODE_FORM_ID: FORM,
    },
    resource_server: { identifier: service.serviceAudience },
    client: { client_id: 'fake-chat-client' },
    user,
    transaction: { protocol: 'oidc-basic-profile' },
    ...over,
  });
  const signIn = (user: Json) => run(LOGIN, eventFor(user), { cache });
  const renew = (user: Json) => run(LOGIN, eventFor(user, { transaction: { protocol: 'oauth2-refresh-token' } }), { cache, canRedirect: false });
  const typeCode = (user: Json, code: string) => run(CONTINUE, eventFor(user, { prompt: { id: FORM, fields: { code } } }), { cache });
  type Outcome = Awaited<ReturnType<typeof run>>;

  /** The person's ID, once it is sure they were let in to their one group with CHAT. */
  function letIn({ claims, ...rest }: Outcome): string {
    assert.deepEqual(rest, { denials: [], renders: [], logs: [] });
    const { id, name } = service.scenario.tenancyGroup;
    const userId = claims[`${NAMESPACE}user_id`];
    assert.deepEqual(claims, {
      [`${NAMESPACE}user_id`]: userId,
      [`${NAMESPACE}tenants`]: { [id]: ['CHAT'] },
      [`${NAMESPACE}default_tenant`]: id,
      [`${NAMESPACE}tenant_names`]: { [id]: name },
    });
    return userId;
  }
  function refused({ claims, denials, renders, logs }: Outcome): string {
    assert.deepEqual({ claims, renders, logs, count: denials.length }, { claims: {}, renders: [], logs: [], count: 1 });
    return denials[0][0];
  }
  function explanationOf({ claims, denials, renders, logs }: Outcome): string {
    assert.deepEqual({ claims, denials, logs, count: renders.length }, { claims: {}, denials: [], logs: [], count: 1 });
    return (renders[0][1] as Json).vars.explanation;
  }

  it('lets someone in by the address the owner added, and knows them at a renewal', async () => {
    const user = newLogin();
    await service.scenario.awaitAddress(user.email);
    const id = letIn(await signIn(user));
    assert.equal(letIn(await renew(user)), id);
  });

  it('asks a stranger for a code, refuses a wrong one and takes the right one once', async () => {
    const user = newLogin('github');
    assert.match(explanationOf(await signIn(user)), /can't use this service yet/);
    const wrong = refused(await typeCode(user, 'FAKE-CODE-1234'));
    assert.match(wrong, /That didn't let you in/);
    const { code } = await service.scenario.makeCode();
    const id = letIn(await typeCode(user, ` ${code} `));
    assert.equal(letIn(await signIn(user)), id);
    assert.equal(refused(await typeCode(newLogin(), code)), wrong);
  });

  it("points someone with an existing account's address to it, and adds the new way by a code made for it", async () => {
    const google = newLogin();
    await service.scenario.awaitAddress(google.email);
    const id = letIn(await signIn(google));
    const password = newLogin('auth0', google.email);
    assert.match(explanationOf(await signIn(password)), /already have an account here that signs in with Google\./);
    assert.match(refused(await renew(password)), /already have an account here that signs in with Google\./);
    const invite = await service.scenario.makeCode();
    assert.match(refused(await typeCode(password, invite.code)), /That didn't let you in/);
    const { code } = await service.scenario.makeAccountCode(id);
    assert.equal(letIn(await typeCode(password, code)), id);
    assert.equal(letIn(await signIn(google)), id);
  });

  it('asks a stranger to verify their address, code or not, and leaves a good code unused', async () => {
    const user = { ...newLogin('github'), email_verified: false };
    const wanted = refused(await signIn(user));
    assert.match(wanted, /Verify your address with that account/);
    const { code } = await service.scenario.makeCode();
    assert.equal(refused(await typeCode(user, code)), wanted);
    assert.equal(refused(await typeCode(user, 'FAKE-CODE-1234')), wanted);
    const verified = { ...user, email_verified: true };
    const id = letIn(await typeCode(verified, code));
    // Once the login is known it needs no address.
    assert.equal(letIn(await signIn(user)), id);
  });

  it('refuses a renewal once access is removed', async () => {
    const { owner, wishlist, awaitAddress } = service.scenario;
    const user = newLogin();
    await awaitAddress(user.email);
    const person = letIn(await signIn(user));
    const { items } = await owner('serviceAccesses', { person, service: wishlist.id });
    await owner('removeServiceAccess', { id: items[0].id });
    assert.match(refused(await renew(user)), /need an invite/);
  });

  it('did all of it with one token', () => assert.equal(tokenRequests, 1));
});
