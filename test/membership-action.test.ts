import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AUTH0_CLAIM_SUFFIXES, createTokenCheck, type TokenCheck } from 'jwt-tenant-auth';
import { startLocalIssuer, type LocalIssuer } from 'jwt-tenant-auth/local-issuer';
import { action, CONTINUE, EXCHANGE, fakeCache, FILE, LOGIN, run, type Json } from './support/run-action.ts';

// Every value here is made up.
const NAMESPACE = 'https://claims.example.test/';
const AUDIENCE = 'https://service.example.test/mcp';
const MEMBERSHIP_AUDIENCE = 'https://membership.example.test/mcp';
const USER = '01jdq8m2k4t9v6x3c5b7n0p2r4';
const HOME = '01jdq8m2k4t9v6x3c5b7n0p2r5';
const CABIN = '01jdq8m2k4t9v6x3c5b7n0p2r6';
const SCRIPT_USER = '01jdq8m2k4t9v6x3c5b7n0p2r7';
const FORM = 'ap_fakeForm123';
const ADMIN_CLIENT = 'fake-admin-page-client';
const SCRIPT_CLIENT = 'fake-script-client';
const CLIENT_SECRET = 'fake-client-secret';
const EMAIL = 'person@example.test';
const CODE = 'FAKE-CODE-1234';
const MEMBER = {
  userId: USER,
  role: 'MEMBER',
  defaultTenancyGroupId: CABIN,
  tenancyGroups: [
    { tenancyGroupId: HOME, name: 'Home' },
    { tenancyGroupId: CABIN, name: 'Cabin ☃' },
  ],
};
const ADMIN = { ...MEMBER, role: 'ADMIN' };
const SCRIPT = { clientId: SCRIPT_CLIENT, userId: SCRIPT_USER, tenancyGroupId: HOME };
const SERVICE: Json = { audience: AUDIENCE, adminUiClientId: ADMIN_CLIENT, roles: ['EDITOR', 'CHAT', 'SCRIPT'], script: SCRIPT };
const OTHER_AUDIENCE = 'https://other-service.example.test/mcp';
const OTHER_SERVICE: Json = {
  audience: OTHER_AUDIENCE,
  adminUiClientId: 'fake-other-admin-page-client',
  roles: ['CHAT', 'SCRIPT', 'PUBLISHER'],
  script: { clientId: 'fake-other-script-client', userId: USER, tenancyGroupId: CABIN },
};
/** The secret SERVICES holding these entries. */
const listing = (...entries: unknown[]) => ({ SERVICES: JSON.stringify(entries) });

/** What the local server, both the membership service and Auth0's token address, answers. */
interface Reply {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
  hang?: boolean;
  /** Sends the headers and the start of a body, and never the rest. */
  stall?: boolean;
}
let server: Server;
// The Action takes https addresses alone, so its calls to this one go to the local server.
const base = 'https://fake-tenant.example.test';
const realFetch = globalThis.fetch;
let calls: { path: string; authorization?: string; contentType?: string; body: Json }[];
let answers: ((call: Json) => Reply)[];
let tokenAnswers: (() => Reply)[];
let tokensIssued: number;

const result = (signIn: unknown) => (call: Json): Reply => ({ body: { jsonrpc: '2.0', id: call.id, result: { signIn, errors: [] } } });
const declared = (...errors: Json[]) => (call: Json): Reply => ({
  body: { jsonrpc: '2.0', id: call.id, error: { code: -32009, message: 'No.', data: { signIn: null, errors } } },
});
const inviteNeeded = (existingAccountProvider: unknown = null) => declared({ __typename: 'InviteNeeded', message: 'No.', existingAccountProvider });
const rpcError = (code: unknown) => (call: Json): Reply => ({ body: { jsonrpc: '2.0', id: call.id, error: { code, message: 'secret detail' } } });

before(async () => {
  server = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    calls.push({ path: req.url!, authorization: req.headers.authorization, contentType: req.headers['content-type'], body });
    const token = (): Reply => ({ body: { access_token: `fake-token-${++tokensIssued}`, token_type: 'Bearer', expires_in: 86400 } });
    const reply = req.url === '/oauth/token' ? (tokenAnswers.shift() ?? token)() : (answers.shift() ?? result(MEMBER))(body);
    if (reply.hang) return;
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
    if (reply.stall) return void res.write('{"jsonrpc":');
    res.end(reply.text ?? JSON.stringify(reply.body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  globalThis.fetch = (url, init) => realFetch(String(url).replace(base, local), init);
});
after(() => {
  globalThis.fetch = realFetch;
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  calls = [];
  answers = [];
  tokenAnswers = [];
  tokensIssued = 0;
});

const serviceCalls = () => calls.filter((c) => c.path === '/jsonrpc');
const tokenCalls = () => calls.filter((c) => c.path === '/oauth/token');

const secretsWith = (over: Json = {}): Json => ({
  CLAIM_NAMESPACE: NAMESPACE,
  SERVICES: JSON.stringify([SERVICE]),
  TOKEN_ISSUER: `${base}/`,
  MEMBERSHIP_SERVICE_URL: base,
  MEMBERSHIP_AUDIENCE,
  MEMBERSHIP_CLIENT_ID: 'fake-membership-client',
  MEMBERSHIP_CLIENT_SECRET: CLIENT_SECRET,
  CODE_FORM_ID: FORM,
  ...over,
});

const login = (provider = 'google-oauth2', over: Json = {}) => ({
  user_id: `${provider}|fake-login`,
  email: EMAIL,
  email_verified: true,
  identities: [{ provider, user_id: 'fake-login', connection: 'fake-connection' }],
  ...over,
});

const eventWith = (over: Json = {}, secrets: Json = {}): Json => ({
  secrets: secretsWith(secrets),
  resource_server: { identifier: AUDIENCE },
  client: { client_id: 'fake-chat-client' },
  user: login(),
  transaction: { protocol: 'oidc-basic-profile', prompt: [] },
  request: { query: {} },
  ...over,
});
const sentForm = (over: Json = {}, secrets: Json = {}) =>
  eventWith({ prompt: { id: FORM, fields: { code: CODE }, vars: {} }, ...over }, secrets);
const asScript = (over: Json = {}, secrets: Json = {}) => eventWith({ client: { client_id: SCRIPT_CLIENT }, ...over }, secrets);
const REFRESH = { transaction: { protocol: 'oauth2-refresh-token' }, request: { query: {} } };
const ON_ADMIN_PAGE = { client: { client_id: ADMIN_CLIENT } };

type Outcome = Awaited<ReturnType<typeof run>>;

function assertUnchanged(outcome: Outcome) {
  assert.deepEqual(outcome, { claims: {}, denials: [], renders: [], logs: [] });
}

function assertLeaksNothing(text: string) {
  for (const value of [CLIENT_SECRET, EMAIL, CODE, 'fake-', USER, HOME, CABIN, 'Cabin', FORM, base, NAMESPACE, AUDIENCE, 'secret detail']) {
    assert.ok(!text.includes(value), `${value} in: ${text}`);
  }
}

/** Gives the reason, once it is sure the login was refused, nothing was set and nothing leaked. */
function reasonOf({ claims, denials, renders, logs }: Outcome, logged = 0): string {
  assert.deepEqual({ claims, renders }, { claims: {}, renders: [] });
  assert.equal(denials.length, 1);
  assert.equal(logs.length, logged, logs.join('\n'));
  for (const text of [...logs, ...denials[0]]) assertLeaksNothing(text);
  return denials[0].at(-1)!;
}

/** A cache with a token the Action asked for some minutes ago. */
function cacheHolding(token: string, minutes: number) {
  const cache = fakeCache();
  cache.set('membership-token:fake-membership-client', `${Date.now() - minutes * 60_000} ${token}`, { ttl: 1000 });
  return cache;
}
const cachedToken = (cache: ReturnType<typeof fakeCache>) => [...cache.entries.values()].map(({ value }) => value.split(' ')[1]);

const TRY_AGAIN = /try again shortly/;
const claim = (outcome: Outcome, suffix: string) => outcome.claims[NAMESPACE + suffix];

describe('the installed files', () => {
  const source = readFileSync(FILE, 'utf8');

  it('exports the three handlers and nothing else', () => {
    assert.deepEqual(Object.keys(action).sort(), [CONTINUE, EXCHANGE, LOGIN].sort());
  });

  it('is under 100 kB, loads nothing and holds no ID or address', () => {
    assert.ok(Buffer.byteLength(source) < 100_000);
    assert.doesNotMatch(source, /\brequire\s*\(|\bimport\b|\bprocess\./);
    assert.doesNotMatch(source, /\b[0-7][0-9a-hjkmnp-tv-z]{25}\b|https?:\/\/|@\w/);
  });

  it('has a form with the one field the Action reads and the variable it sends', () => {
    const { form } = JSON.parse(readFileSync(new URL('../code-form.json', import.meta.url), 'utf8'));
    const components = form.nodes.flatMap((node: Json) => node.config.components);
    const fields = components.filter((c: Json) => c.category === 'FIELD');
    assert.deepEqual(fields.map((f: Json) => [f.id, f.type, f.required, f.sensitive, f.config.max_length]), [['code', 'TEXT', true, true, 200]]);
    assert.ok(components.some((c: Json) => c.config.content?.includes('{{vars.explanation}}')));
    assert.equal(form.ending.resume_flow, true);
  });
});

describe('Post Login: who is asked about', () => {
  it('asks the membership service with its own token', async () => {
    await run(LOGIN, eventWith());
    assert.deepEqual(calls, [
      {
        path: '/oauth/token',
        authorization: undefined,
        contentType: 'application/json',
        body: {
          grant_type: 'client_credentials',
          client_id: 'fake-membership-client',
          client_secret: CLIENT_SECRET,
          audience: MEMBERSHIP_AUDIENCE,
        },
      },
      {
        path: '/jsonrpc',
        authorization: 'Bearer fake-token-1',
        contentType: 'application/json',
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'resolveSignIn',
          params: { audience: AUDIENCE, issuer: `${base}/`, subject: 'google-oauth2|fake-login', email: EMAIL, verifiedEmail: EMAIL },
        },
      },
    ]);
  });

  const addresses: [string, Json, Json][] = [
    ['a Google login, address not verified', login('google-oauth2', { email_verified: false }), {}],
    ['a Google login, verified said as text', login('google-oauth2', { email_verified: 'true' }), {}],
    ['a Google login with no address', login('google-oauth2', { email: undefined }), {}],
    ['a verified password account', login('auth0'), { verifiedEmail: EMAIL }],
    ['a verified GitHub login', login('github'), { verifiedEmail: EMAIL }],
    ['a GitHub login, address not verified', login('github', { email_verified: false }), {}],
    ['a login that only looks like Google', login('oauth2', { user_id: 'google-oauth2|fake' }), { verifiedEmail: EMAIL }],
  ];
  for (const [what, user, sent] of addresses) {
    it(`sends the right addresses for ${what}`, async () => {
      for (const [name, event] of [[LOGIN, eventWith({ user })], [CONTINUE, sentForm({ user })]] as const) {
        calls = [];
        assert.equal(claim(await run(name, event), 'user_id'), USER);
        const { email, verifiedEmail } = serviceCalls()[0].body.params;
        assert.deepEqual({ email, verifiedEmail }, { email: undefined, verifiedEmail: undefined, ...sent });
      }
    });
  }

  for (const [what, user] of [
    ['two identities', login('google-oauth2', { identities: [{ provider: 'google-oauth2' }, { provider: 'github' }] })],
    ['no identity', login('google-oauth2', { identities: [] })],
    ['identities missing', login('google-oauth2', { identities: undefined })],
    ['no user ID', login('google-oauth2', { user_id: undefined })],
    ['no user', undefined],
  ] as const) {
    it(`refuses a login with ${what}, without asking`, async () => {
      for (const event of [eventWith({ user }), eventWith({ user, ...REFRESH })]) {
        assert.match(reasonOf(await run(LOGIN, event)), /can't be used here/);
      }
      assert.match(reasonOf(await run(CONTINUE, sentForm({ user }))), /can't be used here/);
      assert.deepEqual(calls, []);
    });
  }

  it('refuses a password account with no verified address, without asking or showing the form', async () => {
    for (const email_verified of [false, undefined, 'true']) {
      const user = login('auth0', { email_verified });
      for (const [name, event] of [[LOGIN, eventWith({ user })], [LOGIN, eventWith({ user, ...REFRESH })], [CONTINUE, sentForm({ user })]] as const) {
        assert.match(reasonOf(await run(name, event)), /hasn't been verified yet/);
      }
    }
    assert.deepEqual(calls, []);
  });

  it('refuses a password account with no address, without speaking of verifying one', async () => {
    for (const over of [{ email: undefined }, { email: '', email_verified: false }]) {
      for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm]] as const) {
        const reason = reasonOf(await run(name, event({ user: login('auth0', over) })));
        assert.match(reason, /has no email address/);
        assert.doesNotMatch(reason, /verif|link/);
      }
    }
    assert.deepEqual(calls, []);
  });
});

describe('Post Login: the claims', () => {
  const inEach = (...roles: string[]) => ({ [HOME]: roles, [CABIN]: roles });

  it('sets the four claims, with CHAT for a member and an admin', async () => {
    for (const signIn of [MEMBER, ADMIN]) {
      for (const event of [eventWith(), eventWith(REFRESH)]) {
        answers = [result(signIn)];
        assert.deepEqual(await run(LOGIN, event), {
          claims: {
            [NAMESPACE + AUTH0_CLAIM_SUFFIXES.userId]: USER,
            [NAMESPACE + AUTH0_CLAIM_SUFFIXES.tenants]: inEach('CHAT'),
            [NAMESPACE + AUTH0_CLAIM_SUFFIXES.defaultTenant]: CABIN,
            [`${NAMESPACE}tenant_names`]: { [HOME]: 'Home', [CABIN]: 'Cabin ☃' },
          },
          denials: [],
          renders: [],
          logs: [],
        });
      }
    }
  });

  it("gives an admin every role but SCRIPT in each group on the admin page's sign-in, and a member CHAT", async () => {
    for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm]] as const) {
      answers = [result(ADMIN), result(MEMBER)];
      assert.deepEqual(claim(await run(name, event(ON_ADMIN_PAGE)), 'tenants'), inEach('EDITOR', 'CHAT'));
      assert.deepEqual(claim(await run(name, event(ON_ADMIN_PAGE)), 'tenants'), inEach('CHAT'));
    }
  });

  for (const [what, over, secrets] of [
    ['a refresh through the admin page app', { ...ON_ADMIN_PAGE, ...REFRESH }, {}],
    ['an implicit sign-in through it', { ...ON_ADMIN_PAGE, transaction: { protocol: 'oidc-implicit-profile' } }, {}],
    ['a sign-in through it with no protocol', { ...ON_ADMIN_PAGE, transaction: undefined }, {}],
    ['a client ID in another case', { client: { client_id: ADMIN_CLIENT.toUpperCase() } }, {}],
    ['no client, on a service with no admin page', { client: undefined }, listing({ audience: AUDIENCE })],
  ] as [string, Json, Json][]) {
    it(`gives an admin CHAT alone for ${what}`, async () => {
      answers = [result(ADMIN)];
      assert.deepEqual(claim(await run(LOGIN, eventWith(over, secrets)), 'tenants'), inEach('CHAT'));
    });
  }

  it('never gives a person SCRIPT, wherever it is listed and however they sign in', async () => {
    for (const roles of [['SCRIPT', 'CHAT'], ['CHAT', 'SCRIPT', 'EDITOR']]) {
      for (const signIn of [ADMIN, MEMBER]) {
        for (const over of [{}, ON_ADMIN_PAGE, { ...ON_ADMIN_PAGE, ...REFRESH }, { client: { client_id: SCRIPT_CLIENT } }]) {
          for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm]] as const) {
            answers = [result(signIn)];
            const tenants = claim(await run(name, event(over, listing({ ...SERVICE, roles }))), 'tenants') as Record<string, string[]>;
            assert.deepEqual(Object.keys(tenants), [HOME, CABIN]);
            for (const given of Object.values(tenants)) assert.ok(given.includes('CHAT') && !given.includes('SCRIPT'), String(given));
          }
        }
      }
    }
  });

  it('counts bytes, allows exactly 4096, and leaves the names out one byte later', async () => {
    const sizeWith = async (name: string) => {
      answers = [result({ ...MEMBER, tenancyGroups: [{ tenancyGroupId: CABIN, name }] })];
      const { claims, denials } = await run(LOGIN, eventWith());
      assert.deepEqual(denials, []);
      return { size: Buffer.byteLength(JSON.stringify(claims)), names: Object.hasOwn(claims, `${NAMESPACE}tenant_names`) };
    };
    const room = 4096 - (await sizeWith('')).size;
    const snowmen = '☃'.repeat(100); // 3 bytes each
    assert.deepEqual(await sizeWith(snowmen + 'n'.repeat(room - 300)), { size: 4096, names: true });
    assert.equal((await sizeWith(snowmen + 'n'.repeat(room - 299))).names, false);
  });

  it('refuses the login when the claims are too long even without names', async () => {
    const inGroups = (count: number) => {
      const tenancyGroups = Array.from({ length: count }, (_, i) => ({ tenancyGroupId: `01jdq8m2k4t9v6x3c5b7n0${String(i).padStart(4, '0')}`, name: 'n' }));
      return result({ ...MEMBER, defaultTenancyGroupId: tenancyGroups[0].tenancyGroupId, tenancyGroups });
    };
    answers = [inGroups(90), inGroups(110)];
    assert.equal(Object.keys((await run(LOGIN, eventWith())).claims).length, 3);
    assert.match(reasonOf(await run(LOGIN, eventWith())), /4096 bytes/);
  });
});

describe('Post Login: when it needs a code', () => {
  it('shows the form on an interactive login, with a fixed explanation', async () => {
    answers = [inviteNeeded()];
    const { claims, denials, renders, logs } = await run(LOGIN, eventWith());
    assert.deepEqual({ claims, denials, logs }, { claims: {}, denials: [], logs: [] });
    assert.equal(renders.length, 1);
    const [id, options] = renders[0] as [string, Json];
    assert.equal(id, FORM);
    assert.deepEqual(Object.keys(options), ['vars']);
    assert.match(options.vars.explanation, /can't use this service yet/);
  });

  for (const [provider, name] of [
    ['google-oauth2', 'Google'],
    ['auth0', 'an email address and a password'],
    ['github', 'GitHub'],
    ['windowslive', 'Microsoft'],
    ['<b>fake-provider</b>', 'another provider'],
  ]) {
    it(`says that the account signs in with ${name}, on the form and without it, but not after a code`, async () => {
      answers = [inviteNeeded(provider), inviteNeeded(provider), inviteNeeded(provider), inviteNeeded()];
      const shown = await run(LOGIN, eventWith());
      const explanation = (shown.renders[0][1] as Json).vars.explanation as string;
      const wanted = `You already have an account here that signs in with ${name}. Sign in that way instead.`;
      assert.ok(explanation.startsWith(wanted));
      assert.match(explanation, /invite won't work/);
      assert.equal(reasonOf(await run(LOGIN, eventWith(REFRESH))), wanted);
      assert.equal(reasonOf(await run(CONTINUE, sentForm())), reasonOf(await run(CONTINUE, sentForm())));
    });
  }

  it('asks for a verified address instead of a code when the service needs one, in the same words after a code', async () => {
    const reasons = new Set<string>();
    for (const [name, event] of [[LOGIN, eventWith()], [LOGIN, eventWith(REFRESH)], [CONTINUE, sentForm()]] as const) {
      answers = [declared({ __typename: 'VerifiedAddressNeeded', message: 'No.' })];
      reasons.add(reasonOf(await run(name, event)));
    }
    assert.equal(reasons.size, 1);
    assert.match([...reasons][0], /Verify your address with that account, then sign in again/);
  });

  const notInteractive: [string, Json, Json, boolean][] = [
    ['a refresh', REFRESH, {}, true],
    ['a login that can take no redirect, as with prompt=none', {}, {}, false],
    ['a password grant', { transaction: { protocol: 'oauth2-password' } }, {}, true],
    ['a token exchange', { transaction: { protocol: 'oauth2-token-exchange' } }, {}, true],
    ['no protocol', { transaction: undefined }, {}, true],
    ['no form set up', {}, { CODE_FORM_ID: undefined }, true],
  ];
  for (const [what, over, secrets, canRedirect] of notInteractive) {
    it(`refuses without a form for ${what}`, async () => {
      answers = [inviteNeeded()];
      assert.match(reasonOf(await run(LOGIN, eventWith(over, secrets), { canRedirect })), /need an invite/);
    });
  }
});

describe('Post Login: after the form', () => {
  it('uses the code, trimmed, and sets the claims', async () => {
    const outcome = await run(CONTINUE, sentForm({ prompt: { id: FORM, fields: { code: `  ${CODE}\n` } } }));
    assert.equal(claim(outcome, 'user_id'), USER);
    assert.deepEqual(serviceCalls().map((c) => c.body), [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'useSignInCode',
        params: { audience: AUDIENCE, issuer: `${base}/`, subject: 'google-oauth2|fake-login', email: EMAIL, verifiedEmail: EMAIL, code: CODE },
      },
    ]);
  });

  it('refuses with one reason, whatever is wrong with the code, and shows no second form', async () => {
    const reasons = new Set<string>();
    for (const answer of [declared({ __typename: 'CodeRefused', message: 'No.' }), inviteNeeded(), inviteNeeded('google-oauth2')]) {
      answers = [answer];
      reasons.add(reasonOf(await run(CONTINUE, sentForm())));
    }
    calls = [];
    for (const prompt of [
      undefined,
      { id: FORM },
      { id: FORM, fields: {} },
      { id: FORM, fields: { code: '' } },
      { id: FORM, fields: { code: ' \t ' } },
      { id: FORM, fields: { code: 'x'.repeat(201) } },
      { id: FORM, fields: { code: [CODE] } },
      { id: 'ap_other', fields: { code: CODE } },
    ]) {
      reasons.add(reasonOf(await run(CONTINUE, sentForm({ prompt }))));
    }
    reasons.add(reasonOf(await run(CONTINUE, sentForm({ prompt: { fields: { code: CODE } } }, { CODE_FORM_ID: undefined }))));
    assert.deepEqual(calls, []);
    assert.equal(reasons.size, 1);
    assert.match([...reasons][0], /need an invite/);
  });
});

describe('Post Login: when the membership service fails', () => {
  const change = (over: Json) => result({ ...MEMBER, ...over });
  const group = (over: Json) => change({ defaultTenancyGroupId: HOME, tenancyGroups: [{ ...MEMBER.tenancyGroups[0], ...over }] });
  const bad: [string, (call: Json) => Reply][] = [
    ['HTTP 500', () => ({ status: 500 })],
    ['HTTP 403', () => ({ status: 403 })],
    ['HTTP 201', (call) => ({ ...result(MEMBER)(call), status: 201 })],
    ['a redirect', () => ({ status: 307, headers: { location: '/jsonrpc' } })],
    ['no JSON', () => ({ text: '<html>secret detail</html>' })],
    ['null', () => ({ text: 'null' })],
    ['an empty object', () => ({ body: {} })],
    ["another call's ID", () => result(MEMBER)({ id: 2 })],
    ['an unexpected failure', rpcError(-32603)],
    ['bad input', rpcError(-32602)],
    ['an error code that is text', rpcError('secret detail')],
    ['a null error', (call) => ({ body: { jsonrpc: '2.0', id: call.id, error: null } })],
    ['an undeclared error type', declared({ __typename: 'Surprise', message: 'secret detail' })],
    ['two declared errors', declared({ __typename: 'InviteNeeded' }, { __typename: 'InviteNeeded' })],
    ['a declared error with no data', rpcError(-32009)],
    ['a provider that is not text', inviteNeeded(7)],
    ['CodeRefused where no code was sent', declared({ __typename: 'CodeRefused', message: 'No.' })],
    ['no sign-in', result(null)],
    ['a user ID in another form', change({ userId: USER.toUpperCase() })],
    ['a user ID that is missing', change({ userId: undefined })],
    ['a role that is unknown', change({ role: 'OWNER' })],
    ['a role that is missing', change({ role: undefined })],
    ['no tenancy groups', change({ tenancyGroups: [] })],
    ['tenancy groups that are no list', change({ tenancyGroups: { 0: MEMBER.tenancyGroups[0] } })],
    ['a tenancy group ID in another form', group({ tenancyGroupId: '__proto__' })],
    ['a tenancy group listed twice', change({ tenancyGroups: [...MEMBER.tenancyGroups, MEMBER.tenancyGroups[1]] })],
    ['a name that is missing', group({ name: undefined })],
    ['a null tenancy group', change({ tenancyGroups: [null] })],
    ['a default that is not listed', change({ defaultTenancyGroupId: USER })],
    ['no default', change({ defaultTenancyGroupId: null })],
  ];
  for (const [what, answer] of bad) {
    it(`refuses and says to try again for ${what}`, async () => {
      answers = [answer];
      assert.match(reasonOf(await run(LOGIN, eventWith()), 1), TRY_AGAIN);
      assert.equal(serviceCalls().length, 1);
    });
  }

  it('says the same after the form and on a refresh', async () => {
    answers = [() => ({ status: 503 }), () => ({ status: 503 })];
    assert.match(reasonOf(await run(CONTINUE, sentForm()), 1), TRY_AGAIN);
    assert.match(reasonOf(await run(LOGIN, eventWith(REFRESH)), 1), TRY_AGAIN);
  });

  it("refuses when the service can't be reached", async () => {
    const event = eventWith({}, { MEMBERSHIP_SERVICE_URL: 'https://127.0.0.1:1' });
    assert.match(reasonOf(await run(LOGIN, event), 1), TRY_AGAIN);
  });

  for (const [what, answer] of [
    ['HTTP 403', () => ({ status: 403, body: { error: 'access_denied', error_description: 'secret detail' } })],
    ['no token', () => ({ body: { expires_in: 86400 } })],
    ['a token that can be no header', () => ({ body: { access_token: 'a\nb', expires_in: 86400 } })],
    ['no JSON', () => ({ text: 'secret detail' })],
  ] as [string, () => Reply][]) {
    it(`refuses when its own token request gets ${what}`, async () => {
      tokenAnswers = [answer];
      assert.match(reasonOf(await run(LOGIN, eventWith()), 1), TRY_AGAIN);
      assert.deepEqual(serviceCalls(), []);
    });
  }

  it('gives up 10 seconds after it starts, the second try included', { timeout: 14_000 }, async () => {
    tokenAnswers = [() => ({ hang: true })];
    answers = [() => ({ status: 401 })];
    const start = performance.now();
    const outcome = await run(LOGIN, eventWith(), { cache: cacheHolding('fake-token-old', 10) });
    const took = performance.now() - start;
    assert.match(reasonOf(outcome, 1), TRY_AGAIN);
    assert.match(outcome.logs[0], /timed out/);
    assert.ok(took > 9_500 && took < 11_500, `${took} ms`);
  });
});

describe('Post Login: when a body stalls', () => {
  const timeout = AbortSignal.timeout;
  let budgets: number[];
  // The 10 seconds themselves are waited out above.
  before(() => void (AbortSignal.timeout = (ms) => (budgets.push(ms), timeout(300))));
  after(() => void (AbortSignal.timeout = timeout));

  for (const [what, prepare] of [
    ['the token request', () => void (tokenAnswers = [() => ({ stall: true })])],
    ['the membership service', () => void (answers = [() => ({ stall: true })])],
  ] as [string, () => void][]) {
    it(`gives up on ${what} in time`, { timeout: 5_000 }, async () => {
      budgets = [];
      prepare();
      const outcome = await run(LOGIN, eventWith());
      assert.match(reasonOf(outcome, 1), TRY_AGAIN);
      assert.match(outcome.logs[0], /timed out/);
      assert.deepEqual(budgets, [10_000]);
    });
  }
});

describe('Post Login: its own token', () => {
  it('is cached until 5 minutes before it expires, and used again after the form', async () => {
    const cache = fakeCache();
    await run(LOGIN, eventWith(), { cache });
    await run(LOGIN, eventWith(), { cache });
    await run(CONTINUE, sentForm(), { cache });
    assert.equal(tokenCalls().length, 1);
    assert.deepEqual(serviceCalls().map((c) => c.authorization), Array(3).fill('Bearer fake-token-1'));
    const [[key, { ttl }]] = [...cache.entries];
    assert.ok(Buffer.byteLength(key) <= 64);
    assert.equal(ttl, (86400 - 300) * 1000);
  });

  for (const [what, body] of [
    ['expires within 5 minutes', { access_token: 'fake-token', expires_in: 300 }],
    ["doesn't say when it expires", { access_token: 'fake-token' }],
    ['is over 4096 bytes with its time', { access_token: 'f'.repeat(4090), expires_in: 86400 }],
  ] as [string, Json][]) {
    it(`is used but not cached when it ${what}`, async () => {
      const cache = fakeCache();
      tokenAnswers = [() => ({ body })];
      assert.equal(claim(await run(LOGIN, eventWith(), { cache }), 'user_id'), USER);
      assert.equal(cache.entries.size, 0);
    });
  }

  it('is never cached for over 24 hours', async () => {
    const cache = fakeCache();
    tokenAnswers = [() => ({ body: { access_token: 'fake-token', expires_in: 2_592_000 } })];
    await run(LOGIN, eventWith(), { cache });
    assert.equal([...cache.entries.values()][0].ttl, 24 * 60 * 60 * 1000);
  });

  it('is replaced when it was cached 10 minutes ago and is refused', async () => {
    for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm]] as const) {
      const cache = cacheHolding('fake-token-old', 10);
      calls = [];
      tokensIssued = 0;
      answers = [() => ({ status: 401 })];
      assert.equal(claim(await run(name, event(), { cache }), 'user_id'), USER);
      assert.deepEqual(calls.map((c) => c.authorization ?? c.path), ['Bearer fake-token-old', '/oauth/token', 'Bearer fake-token-1']);
      assert.deepEqual(cachedToken(cache), ['fake-token-1']);
    }
  });

  it('is asked for once however many log in while the service refuses every token', async () => {
    const cache = fakeCache();
    answers = Array(6).fill(() => ({ status: 401 }));
    for (const _ of [1, 2, 3]) {
      assert.match(reasonOf(await run(LOGIN, eventWith(), { cache }), 1), TRY_AGAIN);
      assert.match(reasonOf(await run(CONTINUE, sentForm(), { cache }), 1), TRY_AGAIN);
    }
    assert.equal(tokenCalls().length, 1);
    assert.equal(serviceCalls().length, 6);
    // The same token works as soon as the service takes it.
    assert.equal(claim(await run(LOGIN, eventWith(), { cache }), 'user_id'), USER);
    assert.equal(tokenCalls().length, 1);
  });

  it('is replaced once, not twice, when the new one is refused too, and the new one is kept', async () => {
    const cache = cacheHolding('fake-token-old', 60);
    answers = Array(3).fill(() => ({ status: 401 }));
    for (const _ of [1, 2]) assert.match(reasonOf(await run(LOGIN, eventWith(), { cache }), 1), TRY_AGAIN);
    assert.equal(tokenCalls().length, 1);
    assert.equal(serviceCalls().length, 3);
    assert.deepEqual(cachedToken(cache), ['fake-token-1']);
  });

  it('is asked for once in a run whose cache keeps nothing', async () => {
    answers = [() => ({ status: 401 })];
    assert.match(reasonOf(await run(LOGIN, eventWith()), 1), TRY_AGAIN);
    assert.equal(tokenCalls().length, 1);
    assert.equal(serviceCalls().length, 1);
  });

  it('is asked for anew when the cache holds something odd', async () => {
    for (const value of ['fake-token', ' fake', '12 a\nb', 7]) {
      calls = [];
      const cache = { ...fakeCache(), get: () => ({ value }) };
      assert.equal(claim(await run(LOGIN, eventWith(), { cache }), 'user_id'), USER);
      assert.equal(tokenCalls().length, 1);
    }
  });

  it('is fetched each time when the cache fails', async () => {
    const fail = () => {
      throw new Error('cache');
    };
    for (const cache of [{ get: fail, set: fail, delete: fail }, { get: () => undefined, set: () => ({ type: 'error' }), delete: fail }]) {
      assert.equal(claim(await run(LOGIN, eventWith(), { cache }), 'user_id'), USER);
    }
  });
});

describe('every handler', () => {
  for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm], [EXCHANGE, asScript]] as const) {
    it(`${name} leaves another service's token alone, even when the secrets are broken`, async () => {
      for (const resource_server of [{ identifier: 'https://other.example.test/' }, { identifier: `${AUDIENCE}/` }, { identifier: [AUDIENCE] }, {}, undefined]) {
        assertUnchanged(await run(name, event({ resource_server })));
        assertUnchanged(await run(name, { secrets: listing({ audience: AUDIENCE, roles: 7 }), resource_server }));
      }
      // Entries whose audience can't be read belong to nobody, not even to a token with the same oddity.
      for (const audience of [undefined, '', null, 7]) {
        assertUnchanged(await run(name, event({ resource_server: { identifier: audience } }, listing({ ...SERVICE, audience }, null, 'x'))));
      }
      assert.deepEqual(calls, []);
    });

    it(`${name} sets and refuses nothing when SERVICES can't be read, and logs one fixed line`, async () => {
      const lines = new Set<string>();
      for (const SERVICES of [undefined, '', 7, AUDIENCE, `[{"audience":"${AUDIENCE}"`, 'null', '{}', JSON.stringify(SERVICE)]) {
        for (const resource_server of [{ identifier: AUDIENCE }, { identifier: OTHER_AUDIENCE }]) {
          const { logs, ...rest } = await run(name, event({ resource_server }, { SERVICES }));
          assert.deepEqual(rest, { claims: {}, denials: [], renders: [] });
          assert.equal(logs.length, 1);
          assertLeaksNothing(logs[0]);
          lines.add(logs[0]);
        }
      }
      assert.equal((await run(name, { ...event(), secrets: undefined })).logs.length, 1);
      assert.equal(lines.size, 1);
      assert.match([...lines][0], /SERVICES can't be read/);
      assert.deepEqual(calls, []);
    });
  }

  const atFault: [string, string, unknown[]][] = [
    ...['CLAIM_NAMESPACE', 'MEMBERSHIP_AUDIENCE', 'MEMBERSHIP_CLIENT_ID', 'MEMBERSHIP_CLIENT_SECRET'].map(
      (secret): [string, string, unknown[]] => [LOGIN, secret, [undefined, '', 7]],
    ),
    [LOGIN, 'TOKEN_ISSUER', [undefined, 'https://fake.example.test', 'http://127.0.0.1:1/', 'http://fake.example.test/', 'https://fake.example.test/x/', 'https://u:p@fake.example.test/', 'fake']],
    [LOGIN, 'MEMBERSHIP_SERVICE_URL', [undefined, 'http://fake.example.test', 'https://fake.example.test/jsonrpc', 'https://fake.example.test?x', 'http://127.0.0.1:1']],
    [LOGIN, 'CODE_FORM_ID', ['fake form', 'fake\n']],
    [EXCHANGE, 'CLAIM_NAMESPACE', [undefined, '']],
    [EXCHANGE, 'MEMBERSHIP_AUDIENCE', [undefined, '']],
    [EXCHANGE, 'MEMBERSHIP_CLIENT_ID', [undefined, '']],
  ];
  for (const [name, secret, values] of atFault) {
    it(`${name} refuses everyone when ${secret} is missing or malformed, naming it alone`, async () => {
      for (const value of values) {
        const reason = reasonOf(await run(name, eventWith({ client: undefined }, { [secret]: value })));
        assert.match(reason, new RegExp(`malformed: ${secret}\\.$`));
        if (name === LOGIN) assert.equal(reasonOf(await run(CONTINUE, sentForm({}, { [secret]: value }))), reason);
      }
      assert.deepEqual(calls, []);
    });
  }

  it('Post Login takes https addresses, with the slash at the end', async () => {
    const event = eventWith({}, { TOKEN_ISSUER: 'https://127.0.0.1:1/', MEMBERSHIP_SERVICE_URL: 'https://127.0.0.1:1/' });
    assert.match(reasonOf(await run(LOGIN, event), 1), TRY_AGAIN);
  });

  it('refuses with "try again" when anything in it throws, and logs none of it', async () => {
    const fail = () => {
      throw new Error(`secret detail ${CODE}`);
    };
    const throwing: [string, Json, Json][] = [
      [LOGIN, eventWith(), { accessToken: { setCustomClaim: fail } }],
      [CONTINUE, sentForm(), { accessToken: { setCustomClaim: fail } }],
      [EXCHANGE, asScript(), { accessToken: { setCustomClaim: fail } }],
      [LOGIN, eventWith(), { redirect: { canRedirect: fail } }],
      [LOGIN, eventWith(), { prompt: { render: fail } }],
      [LOGIN, Object.defineProperty(eventWith(), 'user', { get: fail }), {}],
      [CONTINUE, Object.defineProperty(sentForm(), 'prompt', { get: fail }), {}],
      [EXCHANGE, Object.defineProperty(asScript(), 'client', { get: fail }), {}],
    ];
    for (const [name, event, api] of throwing) {
      answers = api.redirect || api.prompt ? [inviteNeeded()] : [];
      const outcome = await run(name, event, { api });
      assert.match(reasonOf(outcome, 1), TRY_AGAIN);
      assert.deepEqual(outcome.logs, ['Membership Action: unexpected failure.']);
      assert.equal(outcome.denials[0].length, name === EXCHANGE ? 2 : 1);
    }
  });

  it("each trigger works without what only the other needs", async () => {
    const outcome = await run(LOGIN, eventWith({}, listing({ audience: AUDIENCE })));
    assert.equal(claim(outcome, 'user_id'), USER);
    const secrets = { CLAIM_NAMESPACE: NAMESPACE, MEMBERSHIP_AUDIENCE, MEMBERSHIP_CLIENT_ID: 'fake-membership-client', ...listing(SERVICE) };
    assert.equal(claim(await run(EXCHANGE, { ...asScript(), secrets }), 'user_id'), SCRIPT_USER);
  });
});

describe('SERVICES', () => {
  const HANDLERS = [[LOGIN, eventWith], [CONTINUE, sentForm], [EXCHANGE, asScript]] as const;
  const onOther = { resource_server: { identifier: OTHER_AUDIENCE } };
  const otherScript = { ...onOther, client: { client_id: OTHER_SERVICE.script.clientId } };

  const { adminUiClientId: _app, ...noApp } = SERVICE;
  const { roles: _roles, ...noRoles } = SERVICE;
  const { userId: _userId, ...halfScript } = SCRIPT;
  const faults: [string, string, Json[]][] = [
    ['an admin page app that is missing or no text', 'SERVICES adminUiClientId', [noApp, ...['', 7, null].map((adminUiClientId) => ({ ...SERVICE, adminUiClientId }))]],
    [
      'roles that are missing or malformed',
      'SERVICES roles',
      [noRoles, ...[null, [], ['SCRIPT'], ['EDITOR', 'chat'], 'CHAT SCRIPT', ['CHAT', 'CHAT'], ['CHAT SCRIPT'], ['1CHAT'], ['CHAT\n'], [7]].map((roles) => ({ ...SERVICE, roles }))],
    ],
    [
      'a malformed script',
      'SERVICES script',
      [
        null, 'x', [], halfScript, { ...SCRIPT, extra: 1 }, { ...SCRIPT, clientId: '' }, { ...SCRIPT, userId: 'fake' }, { ...SCRIPT, userId: HOME.slice(1) },
        ...[HOME.toUpperCase(), `8${HOME.slice(1)}`, `${HOME}\n`].map((tenancyGroupId) => ({ ...SCRIPT, tenancyGroupId })),
      ].map((script) => ({ ...SERVICE, script })),
    ],
    ['a field with an unknown name', 'SERVICES', [{ ...SERVICE, adminUIClientId: ADMIN_CLIENT }]],
  ];
  for (const [what, named, entries] of faults) {
    it(`refuses one service alone for ${what}, naming ${named}`, async () => {
      for (const entry of entries) {
        const secrets = listing(entry, OTHER_SERVICE);
        for (const [name, event] of HANDLERS) {
          assert.match(reasonOf(await run(name, event({}, secrets))), new RegExp(`malformed: ${named}\\.$`));
        }
        assert.deepEqual(calls, []);
        assert.equal(claim(await run(LOGIN, eventWith(onOther, secrets)), 'user_id'), USER);
        assert.equal(claim(await run(EXCHANGE, eventWith(otherScript, secrets)), 'default_tenant'), CABIN);
        calls = [];
      }
    });
  }

  it('refuses an audience listed twice, and no other', async () => {
    const secrets = listing(SERVICE, { audience: AUDIENCE }, OTHER_SERVICE);
    for (const [name, event] of HANDLERS) assert.match(reasonOf(await run(name, event({}, secrets))), /malformed: SERVICES audience\.$/);
    assert.equal(claim(await run(LOGIN, eventWith(onOther, secrets)), 'user_id'), USER);
  });

  it("refuses the membership service's own audience, and no other", async () => {
    const secrets = listing({ audience: MEMBERSHIP_AUDIENCE }, SERVICE);
    const resource_server = { identifier: MEMBERSHIP_AUDIENCE };
    for (const [name, event] of HANDLERS) {
      assert.match(reasonOf(await run(name, event({ resource_server }, secrets))), /malformed: SERVICES audience\.$/);
      assert.ok(claim(await run(name, event({}, secrets)), 'user_id'));
    }
  });

  it('refuses both services that share a client ID, whichever field holds it, and no third', async () => {
    const third = { audience: 'https://third-service.example.test/mcp' };
    for (const [clash, named, otherNamed] of [
      [{ adminUiClientId: ADMIN_CLIENT }, 'adminUiClientId', 'adminUiClientId'],
      [{ script: { ...OTHER_SERVICE.script, clientId: SCRIPT_CLIENT } }, 'script', 'script'],
      [{ script: { ...OTHER_SERVICE.script, clientId: ADMIN_CLIENT } }, 'adminUiClientId', 'script'],
    ] as [Json, string, string][]) {
      const secrets = listing(SERVICE, { ...OTHER_SERVICE, ...clash }, third);
      for (const [name, event] of HANDLERS) {
        assert.match(reasonOf(await run(name, event({}, secrets))), new RegExp(`malformed: SERVICES ${named}\\.$`));
        assert.match(reasonOf(await run(name, event(onOther, secrets))), new RegExp(`malformed: SERVICES ${otherNamed}\\.$`));
      }
      assert.equal(claim(await run(LOGIN, eventWith({ resource_server: { identifier: third.audience } }, secrets)), 'user_id'), USER);
    }
  });

  it("refuses the Action's own client ID in either field, for that service alone", async () => {
    const clientId = 'fake-membership-client';
    for (const [entry, named] of [
      [{ ...SERVICE, adminUiClientId: clientId }, 'adminUiClientId'],
      [{ ...SERVICE, script: { ...SCRIPT, clientId } }, 'script'],
    ] as [Json, string][]) {
      const secrets = listing(entry, OTHER_SERVICE);
      for (const [name, event] of HANDLERS) {
        assert.match(reasonOf(await run(name, event({ client: { client_id: clientId } }, secrets))), new RegExp(`malformed: SERVICES ${named}\\.$`));
      }
      assert.equal(claim(await run(EXCHANGE, eventWith(otherScript, secrets)), 'default_tenant'), CABIN);
    }
  });

  it('refuses one client ID for both the admin page and the script', async () => {
    const secrets = listing({ ...SERVICE, script: { ...SCRIPT, clientId: ADMIN_CLIENT } });
    assert.match(reasonOf(await run(EXCHANGE, eventWith(ON_ADMIN_PAGE, secrets))), /malformed: SERVICES adminUiClientId, SERVICES script\.$/);
  });

  // In both orders, so that neither the first nor the last entry can win by its place.
  for (const [order, both] of [['first', listing(SERVICE, OTHER_SERVICE)], ['last', listing(OTHER_SERVICE, SERVICE)]] as const) {
    it(`asks about the token's own service when it is listed ${order}`, async () => {
      for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm]] as const) {
        for (const audience of [AUDIENCE, OTHER_AUDIENCE]) {
          calls = [];
          await run(name, event({ resource_server: { identifier: audience } }, both));
          assert.equal(serviceCalls()[0].body.params.audience, audience);
        }
      }
    });

    it(`gives an admin their roles on their own service's admin page only, when it is listed ${order}`, async () => {
      const rolesFor = async (name: string, event: Json) => {
        answers = [result(ADMIN)];
        return claim(await run(name, event), 'tenants')[HOME];
      };
      const onOtherPage = { client: { client_id: OTHER_SERVICE.adminUiClientId } };
      for (const [name, event] of [[LOGIN, eventWith], [CONTINUE, sentForm]] as const) {
        assert.deepEqual(await rolesFor(name, event(ON_ADMIN_PAGE, both)), ['EDITOR', 'CHAT']);
        assert.deepEqual(await rolesFor(name, event({ ...onOther, ...onOtherPage }, both)), ['CHAT', 'PUBLISHER']);
        assert.deepEqual(await rolesFor(name, event({ ...onOther, ...ON_ADMIN_PAGE }, both)), ['CHAT']);
        assert.deepEqual(await rolesFor(name, event(onOtherPage, both)), ['CHAT']);
        // The same when the token's service has no admin page of its own.
        assert.deepEqual(await rolesFor(name, event({ ...onOther, ...ON_ADMIN_PAGE }, listing(SERVICE, { audience: OTHER_AUDIENCE }))), ['CHAT']);
      }
    });

    it(`gives a script its own service's group only, when it is listed ${order}`, async () => {
      assert.deepEqual(claim(await run(EXCHANGE, asScript({}, both)), 'tenants'), { [HOME]: ['SCRIPT'] });
      assert.deepEqual(claim(await run(EXCHANGE, eventWith(otherScript, both)), 'tenants'), { [CABIN]: ['SCRIPT'] });
      assertUnchanged(await run(EXCHANGE, asScript(onOther, both)));
      assertUnchanged(await run(EXCHANGE, eventWith({ client: otherScript.client }, both)));
      assertUnchanged(await run(EXCHANGE, asScript(onOther, listing(SERVICE, { audience: OTHER_AUDIENCE }))));
    });
  }

  it("serves 14 full entries in Auth0's 4096 characters, and 15 don't fit", async () => {
    // The audience is 55 characters, and Auth0's client IDs are 32.
    const entries = Array.from({ length: 15 }, (_, i) => ({
      audience: `https://service-${String(i).padStart(2, '0')}.example.test/`.padEnd(51, 'x') + '/mcp',
      adminUiClientId: `a${i}`.padEnd(32, 'x'),
      roles: ['CHAT', 'SCRIPT'],
      script: { clientId: `b${i}`.padEnd(32, 'x'), userId: SCRIPT_USER, tenancyGroupId: HOME },
    }));
    assert.equal(entries[0].audience.length, 55);
    assert.ok(listing(...entries).SERVICES.length > 4096);
    const secrets = listing(...entries.slice(0, 14));
    assert.ok(secrets.SERVICES.length <= 4096);
    for (const { audience, script } of entries.slice(0, 14)) {
      const resource_server = { identifier: audience };
      assert.equal(claim(await run(LOGIN, eventWith({ resource_server }, secrets)), 'user_id'), USER);
      assert.equal(claim(await run(EXCHANGE, eventWith({ resource_server, client: { client_id: script.clientId } }, secrets)), 'user_id'), SCRIPT_USER);
    }
  });
});

describe('Credentials Exchange', () => {
  it('gives the script its one fixed tenancy group, and asks nobody', async () => {
    const { claims, denials } = await run(EXCHANGE, asScript());
    assert.deepEqual(denials, []);
    assert.deepEqual(claims, { [`${NAMESPACE}user_id`]: SCRIPT_USER, [`${NAMESPACE}tenants`]: { [HOME]: ['SCRIPT'] }, [`${NAMESPACE}default_tenant`]: HOME });
    assert.deepEqual(calls, []);
  });

  it('leaves any other client alone', async () => {
    for (const client of [{ client_id: 'fake-other' }, {}, undefined]) assertUnchanged(await run(EXCHANGE, eventWith({ client })));
    assertUnchanged(await run(EXCHANGE, eventWith({ client: undefined }, listing({ audience: AUDIENCE }))));
  });

  it("refuses with Auth0's code for it", async () => {
    const { denials } = await run(EXCHANGE, asScript({}, listing({ ...SERVICE, script: { ...SCRIPT, tenancyGroupId: 'x' } })));
    assert.equal(denials[0][0], 'server_error');
  });
});

describe("with jwt-tenant-auth's real token check", () => {
  let issuer: LocalIssuer;
  let check: TokenCheck;
  before(async () => {
    issuer = await startLocalIssuer({ mode: 'test' });
    const trusted = { ...issuer.trustedIssuer, claims: { provider: 'auth0' as const, namespace: NAMESPACE } };
    check = createTokenCheck({ audience: AUDIENCE, trustedIssuers: [trusted], mode: 'test' });
  });
  after(() => issuer.close());

  /** Signs a token holding only the claims a handler set, and has it checked. */
  async function authenticate(claims: Json, tenant?: string) {
    const token = await issuer.issueToken({ audience: AUDIENCE, userId: SCRIPT_USER, tenants: {}, claims });
    return check.authenticate(new Headers({ authorization: `Bearer ${token}`, ...(tenant && { 'tenant-id': tenant }) }));
  }

  it('reads the person, their default tenant and their roles, names or not', async () => {
    answers = [result(ADMIN)];
    const { claims } = await run(LOGIN, eventWith(ON_ADMIN_PAGE));
    const { [`${NAMESPACE}tenant_names`]: names, ...withoutNames } = claims;
    assert.ok(names);
    for (const set of [claims, withoutNames]) {
      for (const [tenant, expected] of [[undefined, CABIN], [HOME, HOME]]) {
        const outcome = await authenticate(set, tenant);
        assert.ok(outcome.ok);
        const { userId, tenantId, roles } = outcome.caller;
        assert.deepEqual({ userId, tenantId, roles }, { userId: USER, tenantId: expected, roles: ['EDITOR', 'CHAT'] });
      }
    }
  });

  it('reads the script', async () => {
    const outcome = await authenticate((await run(EXCHANGE, asScript())).claims);
    assert.ok(outcome.ok);
    assert.deepEqual([outcome.caller.userId, outcome.caller.tenantId, outcome.caller.roles], [SCRIPT_USER, HOME, ['SCRIPT']]);
  });

  it('refuses a token this Action left alone', async () => {
    const { claims } = await run(LOGIN, eventWith({ resource_server: undefined }));
    const outcome = await authenticate(claims);
    assert.equal(!outcome.ok && outcome.outcome, 'unauthenticated');
  });
});
