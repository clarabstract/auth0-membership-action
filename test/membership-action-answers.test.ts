// What is sent, what comes back, the claims, the log and the time limit.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { AUTH0_CLAIM_SUFFIXES, createTokenCheck } from 'jwt-tenant-auth';
import { startLocalIssuer, type LocalIssuer } from 'jwt-tenant-auth/local-issuer';
import {
  AUDIENCE, CABIN, claimsOf, CODE, declared, EMAIL, endings, event, formEvent, HOME, inviteNeeded, type Json, lets,
  login, MEMBERSHIP_AUDIENCE, MS_NS, NS, OWNER_ID, OWNER_TENANT, ownerEvent, reasonOf, RENEWAL, type Reply, result, resume,
  rpcError, SENDS, settings, signIn, SUB, TOKEN_ISSUER, TRY_AGAIN, useFakeService, user, USER, varsOf, verifyNeeded,
  codeRefused, type Answer,
} from './support/fixtures.ts';

useFakeService();

const boom = () => {
  throw new Error('secret detail');
};
const claim = (claims: Json, suffix: string) => claims[NS + suffix];
const base = { audience: AUDIENCE, issuer: TOKEN_ISSUER, subject: SUB };
const resolveParams = { ...base, address: EMAIL, providerVouches: true };
const verifiedForm = (start = 'password', over: Json = {}) => formEvent(start, { vars: { verified_address: EMAIL }, ...over });

describe('what is sent', () => {
  it('asks, then makes the service known, at a login', async () => {
    const { calls } = await login();
    assert.deepEqual(calls.map((c) => [c.method, c.body.params]), [
      ['resolveSignIn', resolveParams],
      ['makeServiceKnown', { audience: AUDIENCE, name: 'Example service', roles: ['CHAT', 'SCRIPT', 'EDITOR'] }],
    ]);
  });

  it('only asks at a renewal, and asks again each time', async () => {
    for (let time = 0; time < 2; time++) {
      const { calls } = await login(event({ transaction: RENEWAL }));
      assert.deepEqual(calls.map((c) => [c.method, c.body.params]), [['resolveSignIn', resolveParams]]);
    }
  });

  it('makes the service known at any login that is not a renewal', async () => {
    const password = event({ transaction: { protocol: 'oauth2-password', requested_scopes: ['openid'] } });
    assert.deepEqual((await login(password)).methods, ['resolveSignIn', 'makeServiceKnown']);
  });

  const sends: [string, Json, Json][] = [
    ['an address not verified', { email_verified: false }, { address: EMAIL, providerVouches: false }],
    ['verified said as text', { email_verified: 'true' }, { address: EMAIL, providerVouches: false }],
    ['verified said as 1', { email_verified: 1 }, { address: EMAIL, providerVouches: false }],
    ['nothing about verifying', { email_verified: undefined }, { address: EMAIL, providerVouches: false }],
    ['no address', { email: undefined }, { providerVouches: false }],
    ['an empty address', { email: '' }, { providerVouches: false }],
    ['an address that is not a string', { email: [EMAIL] }, { providerVouches: false }],
    ['an email address and a password, verified', { user_id: 'auth0|abc' }, { subject: 'auth0|abc', address: EMAIL, providerVouches: false }],
    ['Discord', { user_id: 'oauth2|discord|55' }, { subject: 'oauth2|discord|55', address: EMAIL, providerVouches: true }],
    ['an address as given, untrimmed', { email: ' Person@Example.TEST ' }, { address: ' Person@Example.TEST ', providerVouches: true }],
  ];
  for (const [what, over, params] of sends) {
    it(`sends the right arguments for ${what}`, async () => {
      for (const outcome of [await login(event({ user: user(over) })), await resume(formEvent('code', { user: user(over) }))]) {
        assert.deepEqual(outcome.calls[0].body.params, { ...base, ...params });
      }
    });
  }

  it('records the verified address, asks, then uses the code, with exactly these arguments', async () => {
    const { calls } = await resume(verifiedForm('password', { fields: { code: ` \t${CODE}\n ` }, user: user({ user_id: 'auth0|abc' }) }), {
      settings: SENDS(),
      answers: { resolveSignIn: inviteNeeded() },
    });
    const params = { ...base, subject: 'auth0|abc', address: EMAIL, providerVouches: false };
    assert.deepEqual(calls.map((c) => [c.method, c.body.params]), [
      ['recordVerifiedAddress', { issuer: TOKEN_ISSUER, subject: 'auth0|abc', address: EMAIL }],
      ['resolveSignIn', params],
      ['useSignInCode', { ...params, code: CODE }],
    ]);
  });
});

describe('claims', () => {
  const inEach = (...roles: string[]) => ({ [HOME]: roles, [CABIN]: roles });
  const four = (roles: string[]) => ({
    [`${NS}user_id`]: USER,
    [`${NS}tenants`]: inEach(...roles),
    [`${NS}default_tenant`]: CABIN,
    [`${NS}tenant_names`]: { [HOME]: 'Home', [CABIN]: 'Cabin ☃' },
  });

  it('sets the four claims and nothing else, by login, renewal and after the form', async () => {
    for (const outcome of [await login(), await login(event({ transaction: RENEWAL })), await resume(formEvent('offer'))]) {
      assert.deepEqual(claimsOf(outcome), four(['CHAT']));
    }
  });

  const roles: [string, unknown, string[]][] = [
    ['none', [], ['CHAT']],
    ['missing', undefined, ['CHAT']],
    ['null', null, ['CHAT']],
    ['a string', 'EDITOR', ['CHAT']],
    ['an object', { 0: 'EDITOR' }, ['CHAT']],
    ['one', ['EDITOR'], ['CHAT', 'EDITOR']],
    ['SCRIPT', ['SCRIPT'], ['CHAT', 'SCRIPT']],
    ['out of order, repeated and with CHAT', ['EDITOR', 'CHAT', 'SCRIPT', 'EDITOR'], ['CHAT', 'SCRIPT', 'EDITOR']],
    ['others that do not count', ['editor', 'EDITOR ', 'EDIT', 'GONE', 5, null, ['SCRIPT'], {}], ['CHAT']],
  ];
  for (const [what, otherRoles, expected] of roles) {
    it(`gives a member CHAT and what otherRoles names: ${what}`, async () => {
      const claims = claimsOf(await login(event(), { answers: { resolveSignIn: lets({ otherRoles }) } }));
      assert.deepEqual(claim(claims, 'tenants'), inEach(...expected));
    });
  }

  it('gives an admin every role, in the order of the settings, whatever the app and scopes', async () => {
    const set = settings({}, { roles: ['EDITOR', 'CHAT', 'SCRIPT'] });
    const answers = { resolveSignIn: lets({ role: 'ADMIN', otherRoles: 'junk' }) };
    for (const happening of [event(), event({ client: undefined }), event({ transaction: RENEWAL })]) {
      assert.deepEqual(claim(claimsOf(await login(happening, { settings: set, answers })), 'tenants'), inEach('EDITOR', 'CHAT', 'SCRIPT'));
    }
    const member = { resolveSignIn: lets({ otherRoles: ['SCRIPT', 'EDITOR'] }) };
    assert.deepEqual(claim(claimsOf(await login(event(), { settings: set, answers: member })), 'tenants'), inEach('EDITOR', 'CHAT', 'SCRIPT'));
  });

  it('takes a good answer with fields it does not know', async () => {
    const value = { signIn: { ...signIn(), more: 1 }, addressUnverified: false, errors: [], more: 2 };
    assert.deepEqual(claimsOf(await login(event(), { answers: { resolveSignIn: result(value) } })), four(['CHAT']));
  });

  describe('the 4096 bytes', () => {
    const bytes = (claims: Json) => Buffer.byteLength(JSON.stringify(claims));
    const withName = (name: string) => ({ tenancyGroups: [{ tenantId: CABIN, name }] });
    const fourFor = (name: string) => ({
      [`${NS}user_id`]: USER,
      [`${NS}tenants`]: { [CABIN]: ['CHAT'] },
      [`${NS}default_tenant`]: CABIN,
      [`${NS}tenant_names`]: { [CABIN]: name },
    });

    it('keeps the names at exactly 4096, counted in UTF-8, and leaves them out one byte later', async () => {
      const room = 4096 - bytes(fourFor(''));
      const snowmen = '☃'.repeat(100); // 3 bytes each
      for (const [extra, names] of [[0, true], [1, false]] as const) {
        const name = snowmen + 'n'.repeat(room - 300 + extra);
        assert.equal(bytes(fourFor(name)), 4096 + extra);
        const claims = claimsOf(await login(event(), { answers: { resolveSignIn: lets(withName(name)) } }));
        const { [`${NS}tenant_names`]: _, ...three } = fourFor(name);
        assert.deepEqual(claims, names ? fourFor(name) : three);
      }
    });

    /** Roles with which an admin's three claims, in one group, take exactly `size` bytes. */
    function rolesFor(size: number) {
      const three = (roles: string[]) => ({ [`${NS}user_id`]: USER, [`${NS}tenants`]: { [CABIN]: roles }, [`${NS}default_tenant`]: CABIN });
      const roles = ['CHAT'];
      while (size - bytes(three(roles)) > 80) roles.push(`R${roles.length}`.padEnd(64, 'x'));
      const left = size - bytes(three(roles));
      if (left > 40) roles.push('S'.padEnd(20, 'x'));
      roles.push('T'.padEnd(size - bytes(three(roles)) - 3, 'x'));
      assert.equal(bytes(three(roles)), size);
      return roles;
    }

    it('lets three claims of exactly 4096 in, and refuses one byte more', async () => {
      const answers = { resolveSignIn: lets({ role: 'ADMIN', ...withName('n') }) };
      const roles = rolesFor(4096);
      const claims = claimsOf(await login(event(), { settings: settings({}, { roles }), answers }));
      assert.equal(Object.keys(claims).length, 3);
      assert.equal(bytes(claims), 4096);
      const over = await login(event(), { settings: settings({}, { roles: rolesFor(4097) }), answers });
      assert.equal(reasonOf(over), await endings.size());
    });

    it('refuses after the form too, and after making the service known at a login', async () => {
      const tenancyGroups = Array.from({ length: 200 }, (_, i) => ({ tenantId: `01jdq8m2k4t9v6x3c5b7n0${String(i).padStart(4, '0')}`, name: 'n' }));
      const answers = { resolveSignIn: lets({ tenancyGroups, defaultTenantId: tenancyGroups[0].tenantId }) };
      const first = await login(event(), { answers });
      assert.equal(reasonOf(first), await endings.size());
      assert.deepEqual(first.methods, ['resolveSignIn', 'makeServiceKnown']);
      assert.equal(reasonOf(await resume(formEvent('code'), { answers })), await endings.size());
    });
  });
});

const good = signIn();
const answered = (over: Json, addressUnverified: unknown = false): Answer => result({ signIn: { ...good, ...over }, addressUnverified, errors: [] });
const envelope = (body: (call: Json) => unknown, more: Reply = {}): Answer => (call) => ({ body: body(call), ...more });
const withStatus = (status: number): Answer => (call) => ({ ...lets()(call), status });
const fine = { signIn: good, addressUnverified: false, errors: [] };

/** Answers that are odd from any call. */
const ODD_ENVELOPES: [string, Answer][] = [
  ['not JSON', () => ({ text: '<html>secret detail</html>' })],
  ['an empty body', () => ({ text: '' })],
  ['JSON null', () => ({ text: 'null' })],
  ['a number', () => ({ text: '5' })],
  ['an array', envelope((call) => [{ jsonrpc: '2.0', id: call.id, result: fine }])],
  ['no id', envelope(() => ({ jsonrpc: '2.0', result: fine }))],
  ['a null id', envelope(() => ({ jsonrpc: '2.0', id: null, result: fine }))],
  ['another id', envelope((call) => ({ jsonrpc: '2.0', id: `${call.id}x`, result: fine }))],
  ['neither result nor error', envelope((call) => ({ jsonrpc: '2.0', id: call.id }))],
  ['a connection closed', () => ({ drop: true })],
  ['another JSON-RPC code', rpcError(-32603)],
  ['not allowed', rpcError(-32003)],
  ['a declared error code with no data', rpcError(-32009)],
  ['no errors in data', rpcError(-32009, { errors: [] })],
  ['two declared errors', rpcError(-32009, { errors: [{ __typename: 'VerifiedAddressNeeded' }, { __typename: 'InviteNeeded' }] })],
  ['an unknown declared error', declared('SomethingElse')],
  ['a declared error with no type', rpcError(-32009, { errors: [{ message: 'x' }] })],
  ['a declared error under another code', rpcError(-32004, { errors: [{ __typename: 'InviteNeeded' }] })],
];
const ODD_SIGN_INS: [string, Answer][] = [
  ['a result of null', result(null)],
  ['no signIn', result({ addressUnverified: false, errors: [] })],
  ['a signIn of null', result({ signIn: null, addressUnverified: false, errors: [] })],
  ['no addressUnverified', result({ signIn: good, errors: [] })],
  ['addressUnverified null', result({ signIn: good, addressUnverified: null, errors: [] })],
  ['addressUnverified as text', answered({}, 'false')],
  ['no userId', answered({ userId: undefined })],
  ['a userId not in wire form', answered({ userId: USER.toUpperCase() })],
  ['no role', answered({ role: undefined })],
  ['another role', answered({ role: 'OWNER' })],
  ['a role in other case', answered({ role: 'admin' })],
  ['no tenancy group', answered({ tenancyGroups: [] })],
  ['tenancy groups not a list', answered({ tenancyGroups: {} })],
  ['a tenancy group of null', answered({ tenancyGroups: [null] })],
  ['a tenantId not in wire form', answered({ tenancyGroups: [{ tenantId: 'x', name: 'n' }], defaultTenantId: 'x' })],
  ['a tenancy group twice', answered({ tenancyGroups: [...good.tenancyGroups, good.tenancyGroups[0]] })],
  ['a tenancy group with no name', answered({ tenancyGroups: [{ tenantId: CABIN }] })],
  ['a name that is not a string', answered({ tenancyGroups: [{ tenantId: CABIN, name: 5 }] })],
  ['no defaultTenantId', answered({ defaultTenantId: undefined })],
  ['a defaultTenantId not listed', answered({ defaultTenantId: OWNER_TENANT })],
  ...[201, 202, 400, 401, 403, 404, 405, 413, 429, 500, 502, 503].map((status): [string, Answer] => [`HTTP ${status}`, withStatus(status)]),
  ['HTTP 204', () => ({ status: 204, text: '' })],
  ...[301, 302, 303, 307, 308].map((status): [string, Answer] => [
    `a redirect, ${status}`,
    () => ({ status, headers: { location: '/elsewhere' }, text: '' }),
  ]),
];

async function assertTryAgain(outcome: Awaited<ReturnType<typeof login>>) {
  assert.equal(reasonOf(outcome, 1), TRY_AGAIN);
}

describe('answers to resolveSignIn that are not good', () => {
  for (const [what, resolveSignIn] of [...ODD_ENVELOPES, ...ODD_SIGN_INS, ['CodeRefused, which it never gives', codeRefused()] as const]) {
    it(`says to try again for ${what}, at a login, a renewal and after the form`, async () => {
      for (const make of [
        () => login(event(), { answers: { resolveSignIn } }),
        () => login(event({ transaction: RENEWAL }), { answers: { resolveSignIn } }),
        () => resume(formEvent('code', { fields: { code: CODE } }), { answers: { resolveSignIn } }),
      ]) {
        const outcome = await make();
        await assertTryAgain(outcome);
        // Not made again, no redirect followed, and the service isn't made known.
        assert.deepEqual(outcome.methods, ['resolveSignIn']);
      }
    });
  }
});

describe('answers to the other calls', () => {
  const asksForInvite = { resolveSignIn: inviteNeeded() };
  const typed = formEvent('code', { fields: { code: CODE } });

  for (const [what, useSignInCode] of [...ODD_ENVELOPES, ...ODD_SIGN_INS, ['InviteNeeded, which it never gives', inviteNeeded()] as const]) {
    it(`useSignInCode: ${what} says to try again`, async () => {
      const outcome = await resume(typed, { answers: { ...asksForInvite, useSignInCode } });
      await assertTryAgain(outcome);
      assert.deepEqual(outcome.methods, ['resolveSignIn', 'useSignInCode']);
    });
  }

  for (const [what, recordVerifiedAddress] of [
    ...ODD_ENVELOPES,
    ['InviteNeeded', inviteNeeded()],
    ['ServiceAlreadyKnown', declared('ServiceAlreadyKnown')],
    ['HTTP 500', withStatus(500)],
  ] as [string, Answer][]) {
    it(`recordVerifiedAddress: ${what} says to try again`, async () => {
      const outcome = await resume(verifiedForm(), { settings: SENDS(), answers: { recordVerifiedAddress } });
      await assertTryAgain(outcome);
      assert.deepEqual(outcome.methods, ['recordVerifiedAddress']);
    });
  }

  for (const [what, recordVerifiedAddress] of [
    ['AddressAlreadyVerified', declared('AddressAlreadyVerified')],
    ['a result of null', result(null)],
    ['any result', result('x')],
  ] as [string, Answer][]) {
    it(`recordVerifiedAddress: ${what} is good`, async () => {
      const outcome = await resume(verifiedForm(), { settings: SENDS(), answers: { recordVerifiedAddress } });
      claimsOf(outcome);
      assert.deepEqual(outcome.methods, ['recordVerifiedAddress', 'resolveSignIn']);
    });
  }

  for (const [what, makeServiceKnown] of [
    ['ServiceAlreadyKnown', declared('ServiceAlreadyKnown')],
    ['a result of null', result(null)],
    ['any result', result(5)],
  ] as [string, Answer][]) {
    it(`makeServiceKnown: ${what} is good, and nothing is logged`, async () => {
      claimsOf(await login(event(), { answers: { makeServiceKnown } }));
    });
  }

  for (const [what, makeServiceKnown] of [
    ...ODD_ENVELOPES,
    ['AddressAlreadyVerified', declared('AddressAlreadyVerified')],
    ['bad input', rpcError(-32602)],
    ['HTTP 500', withStatus(500)],
    ['a redirect', () => ({ status: 307, headers: { location: '/elsewhere' }, text: '' })],
  ] as [string, Answer][]) {
    it(`makeServiceKnown: ${what} logs one line and changes nothing`, async () => {
      const answers = { makeServiceKnown };
      const letIn = await login(event(), { answers });
      assert.deepEqual(claimsOf(letIn, 1), claimsOf(await login()));
      assert.match(letIn.logs[0], /known/i);
      const refused = await login(event(), { canRedirect: false, answers: { ...answers, resolveSignIn: inviteNeeded() } });
      assert.equal(reasonOf(refused, 1), await endings.inviteNeeded());
      const shown = await login(event(), { answers: { ...answers, resolveSignIn: inviteNeeded() } });
      assert.equal(varsOf(shown, 1).start, 'code');
    });
  }

  it('makes the service known after a refusal too, before the form', async () => {
    for (const resolveSignIn of [inviteNeeded(), inviteNeeded('google-oauth2'), verifyNeeded(), lets({}, true)]) {
      for (const canRedirect of [true, false]) {
        const outcome = await login(event(), { canRedirect, settings: SENDS(), answers: { resolveSignIn } });
        assert.deepEqual(outcome.methods, ['resolveSignIn', 'makeServiceKnown']);
      }
    }
  });
});

describe('the log for "try again"', () => {
  const logFor = async (resolveSignIn: Answer) => (await login(event(), { answers: { resolveSignIn } })).logs.join('\n');

  it('names the step and how it failed', async () => {
    assert.match(await logFor(withStatus(503)), /503/);
    assert.match(await logFor(rpcError(-32603)), /-32603/);
    assert.match(await logFor(() => ({ drop: true })), /reach|connect|network/i);
    assert.match(await logFor(() => ({ text: 'x' })), /odd|unexpected|bad|JSON/i);
    assert.match(await logFor(withStatus(503)), /resolve/i);
    const used = await resume(formEvent('code', { fields: { code: CODE } }), {
      answers: { resolveSignIn: inviteNeeded(), useSignInCode: withStatus(502) },
    });
    assert.match(used.logs[0], /502/);
    assert.match(used.logs[0], /code/i);
  });
});

describe('when something throws', () => {
  const throwing = (key: string, over: Json = {}) => {
    const happening = event(over);
    Object.defineProperty(happening, key, { get: boom, enumerable: true });
    return happening;
  };

  for (const key of ['user', 'client', 'transaction']) {
    it(`says to try again when reading ${key} throws`, async () => {
      assert.equal(reasonOf(await login(throwing(key)), 1), TRY_AGAIN);
    });
  }

  it('says to try again when canRedirect or render throws', async () => {
    const answers = { resolveSignIn: inviteNeeded() };
    for (const api of [{ redirect: { canRedirect: boom } }, { prompt: { render: boom } }]) {
      assert.equal(reasonOf(await login(event(), { answers, api }), 1), TRY_AGAIN);
    }
  });

  it('says to try again when setting a claim throws, whichever it is', async () => {
    for (const failing of ['user_id', 'tenants', 'default_tenant', 'tenant_names']) {
      const setCustomClaim = (name: string) => {
        if (name === NS + failing) boom();
      };
      const outcome = await login(event(), { api: { accessToken: { setCustomClaim } } });
      // A claim set before it may stay: no token is issued.
      assert.deepEqual(outcome.denials, [TRY_AGAIN], failing);
      assert.equal(outcome.logs.length, 1);
    }
  });

  it('rejects with the very error when deny throws, and only then', async () => {
    const error = new Error('fake deny failure');
    const api = {
      access: {
        deny: () => {
          throw error;
        },
      },
    };
    const same = (thrown: unknown) => thrown === error;
    for (const make of [
      () => login(event({ user: user({ identities: [] }) }), { api }),
      () => login(event(), { api, settings: settings({}, { roles: [] }) }),
      () => login(event(), { api, answers: { resolveSignIn: rpcError(-32603) } }),
      () => login(event(), { api, canRedirect: false, answers: { resolveSignIn: inviteNeeded() } }),
      () => login(ownerEvent({ user: user() }), { api }),
      () => resume(formEvent('verify'), { api }),
      () => resume(ownerEvent(), { api }),
    ]) {
      await assert.rejects(make, same);
    }
  });
});

describe('the ten seconds', () => {
  it('gives makeServiceKnown only what resolveSignIn left, and then ends as it would have', { timeout: 30_000 }, async () => {
    const started = Date.now();
    const slow: Answer = (call) => ({ ...lets()(call), delay: 6000 });
    const outcome = await login(event(), { answers: { resolveSignIn: slow, makeServiceKnown: () => ({ stall: true }) } });
    const took = Date.now() - started;
    claimsOf(outcome, 1);
    assert.match(outcome.logs[0], /known/i);
    assert.ok(took < 10_800, `took ${took} ms`);
  });

  it('spends it on all the calls together, and says to try again when it runs out', { timeout: 30_000 }, async () => {
    const started = Date.now();
    const outcome = await resume(verifiedForm('password', { fields: { code: CODE } }), {
      settings: SENDS(),
      answers: {
        recordVerifiedAddress: (call) => ({ ...result({})(call), delay: 3500 }),
        resolveSignIn: (call) => ({ ...inviteNeeded()(call), delay: 3500 }),
        useSignInCode: () => ({ hang: true }),
      },
    });
    const took = Date.now() - started;
    assert.equal(reasonOf(outcome, 1), TRY_AGAIN);
    assert.match(outcome.logs[0], /time|timed out/i);
    assert.deepEqual(outcome.methods, ['recordVerifiedAddress', 'resolveSignIn', 'useSignInCode']);
    assert.ok(took < 10_800, `took ${took} ms`);
  });
});

describe('the claims through the real token check', () => {
  let issuer: LocalIssuer;
  before(async () => {
    issuer = await startLocalIssuer({ mode: 'test' });
  });
  after(() => issuer.close());

  /** Signs a token holding only the claims a handler set, and has it checked. */
  async function authenticate(namespace: string, audience: string, claims: Json, tenant?: string) {
    const trusted = { ...issuer.trustedIssuer, claims: { provider: 'auth0' as const, namespace } };
    const check = createTokenCheck({ audience, trustedIssuers: [trusted], mode: 'test' });
    const token = await issuer.issueToken({ audience, userId: USER, tenants: {}, claims });
    return check.authenticate(new Headers({ authorization: `Bearer ${token}`, ...(tenant && { 'tenant-id': tenant }) }));
  }

  it('reads the person, their tenants and their roles', async () => {
    const claims = claimsOf(await login(event(), { answers: { resolveSignIn: lets({ role: 'ADMIN' }) } }));
    for (const [tenant, expected] of [[undefined, CABIN], [HOME, HOME]] as const) {
      const outcome = await authenticate(NS, AUDIENCE, claims, tenant);
      assert.ok(outcome.ok);
      const { userId, tenantId, roles } = outcome.caller;
      assert.deepEqual({ userId, tenantId, roles }, { userId: USER, tenantId: expected, roles: ['CHAT', 'SCRIPT', 'EDITOR'] });
    }
    assert.deepEqual(Object.keys(claims).sort(),
      Object.values(AUTH0_CLAIM_SUFFIXES).map((suffix) => NS + suffix).sort());
  });

  it("reads the owner at the membership service", async () => {
    const outcome = await authenticate(MS_NS, MEMBERSHIP_AUDIENCE, (await login(ownerEvent())).claims);
    assert.ok(outcome.ok);
    const { userId, tenantId, roles } = outcome.caller;
    assert.deepEqual({ userId, tenantId, roles }, { userId: OWNER_ID, tenantId: OWNER_TENANT, roles: ['CHAT', 'SCRIPT', 'OWNER'] });
    assert.deepEqual({ ...outcome.tenantNames }, { [OWNER_TENANT]: 'Membership' });
  });
});
