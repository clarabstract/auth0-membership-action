/**
 * Made-up settings and events, a local stand-in for the membership service,
 * and the assertions the tests share. Every value here is made up.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before } from 'node:test';
import { CONTINUE, LOGIN, run, type Json, type Outcome, type RunOptions } from './run-action.ts';

export { CONTINUE, LOGIN, type Json };

export const BASE = 'https://members.example.test';
export const MEMBERSHIP_AUDIENCE = 'https://members.example.test/mcp';
export const AUDIENCE = 'https://service.example.test/mcp';
export const OTHER_AUDIENCE = 'https://other.example.test/mcp';
export const MS_NS = 'https://members.example.test/';
export const NS = 'https://service.example.test/';
export const TOKEN_ISSUER = 'https://sign-in.example.test/';
export const LOGOUT = `${TOKEN_ISSUER}v2/logout`;
export const ISSUER = 'https://auth0-membership-action.invalid/';
export const FORM = 'ap_fakeForm';
export const ADMIN_CLIENT = 'fake-admin-pages-client';
export const APP_CLIENT = 'fake-chat-client';
export const ADMIN_PAGE = 'https://service.example.test/admin/';
export const SCRIPTS = 'http://127.0.0.1:43110/signed-in';
export const MS_ADMIN_PAGE = 'https://members.example.test/admin/';
export const ADMIN_SCOPE = 'example:admin';
export const OWNER_SUB = 'google-oauth2|700800900';
export const SUB = 'google-oauth2|900100200';
export const OWNER_ID = '01jdq8m2k4t9v6x3c5b7n0p2r6';
export const OWNER_TENANT = '01jdq8m2k4t9v6x3c5b7n0p2r5';
export const USER = '01jdq8m2k4t9v6x3c5b7n0p2r4';
export const HOME = '01jdq8m2k4t9v6x3c5b7n0p2r7';
export const CABIN = '01jdq8m2k4t9v6x3c5b7n0p2r8';
export const EMAIL = 'person@example.test';
export const CODE = 'FAKE-CODE-1234';
export const TRY_AGAIN = "Signing in isn't working right now. Try again in a few minutes.";

const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
export const JWK = pair.privateKey.export({ format: 'jwk' }) as Json;
export const KEY = JSON.stringify(JWK);

// --- Settings ---

/** The settings object. A field given as `undefined` is left out. */
export function settings(membership: Json = {}, service: Json = {}, others: unknown[] = []): Json {
  return {
    membershipService: {
      claimNamespace: MS_NS,
      roles: ['CHAT', 'SCRIPT', 'OWNER'],
      adminPagesClientId: ADMIN_CLIENT,
      adminPageAddress: MS_ADMIN_PAGE,
      owner: { auth0UserId: OWNER_SUB, userId: OWNER_ID, tenantId: OWNER_TENANT },
      tokenIssuer: TOKEN_ISSUER,
      address: BASE,
      signInFormId: FORM,
      sendsMessages: false,
      ...membership,
    },
    services: [serviceEntry(service), ...others],
  };
}
export function serviceEntry(over: Json = {}): Json {
  return {
    name: 'Example service',
    audience: AUDIENCE,
    claimNamespace: NS,
    roles: ['CHAT', 'SCRIPT', 'EDITOR'],
    adminScope: ADMIN_SCOPE,
    adminPagesClientId: ADMIN_CLIENT,
    adminPageAddress: ADMIN_PAGE,
    scriptsAddress: SCRIPTS,
    ...over,
  };
}
export const otherEntry = (over: Json = {}) =>
  serviceEntry({ name: 'Other service', audience: OTHER_AUDIENCE, claimNamespace: 'https://other.example.test/', ...over });
/** Settings where the form may send messages. */
export const SENDS = () => settings({ sendsMessages: true });

// --- Events ---

export const user = (over: Json = {}): Json => ({
  user_id: SUB,
  email: EMAIL,
  email_verified: true,
  identities: [{ provider: 'fake-provider' }],
  ...over,
});
export const transaction = (over: Json = {}): Json => ({
  protocol: 'oidc-basic-profile',
  redirect_uri: 'https://app.example.test/callback',
  response_mode: 'query',
  requested_scopes: ['openid'],
  ...over,
});
export const RENEWAL: Json = { protocol: 'oauth2-refresh-token' };

/** A login to the listed service. */
export const event = (over: Json = {}): Json => ({
  secrets: { MEMBERSHIP_SIGNING_KEY: KEY },
  resource_server: { identifier: AUDIENCE },
  client: { client_id: APP_CLIENT },
  user: user(),
  connection: { name: 'google-oauth2' },
  transaction: transaction(),
  ...over,
});
/** The owner's login to the membership service. */
export const ownerEvent = (over: Json = {}): Json =>
  event({
    resource_server: { identifier: MEMBERSHIP_AUDIENCE },
    client: { client_id: ADMIN_CLIENT },
    user: user({ user_id: OWNER_SUB }),
    transaction: transaction({ redirect_uri: MS_ADMIN_PAGE }),
    ...over,
  });
/** A login the form paused, now sent. */
export const formEvent = (start: unknown, { fields = {}, vars = {}, ...over }: Json = {}): Json =>
  event({ prompt: { id: FORM, fields, vars: { start, ...vars } }, ...over });

// --- The stand-in membership service ---

export interface Reply {
  status?: number;
  body?: unknown;
  text?: string;
  headers?: Record<string, string>;
  /** Milliseconds before answering. */
  delay?: number;
  hang?: boolean;
  /** Sends the headers and the start of a body, and never the rest. */
  stall?: boolean;
  /** Closes the connection with no answer. */
  drop?: boolean;
}
export type Answer = (call: Json) => Reply;
export type Method = 'resolveSignIn' | 'useSignInCode' | 'recordVerifiedAddress' | 'makeServiceKnown';

export const signIn = (over: Json = {}): Json => ({
  userId: USER,
  role: 'MEMBER',
  otherRoles: [],
  defaultTenantId: CABIN,
  tenancyGroups: [
    { tenantId: HOME, name: 'Home' },
    { tenantId: CABIN, name: 'Cabin ☃' },
  ],
  ...over,
});
export const result = (value: unknown): Answer => (call) => ({ body: { jsonrpc: '2.0', id: call.id, result: value } });
export const lets = (over: Json = {}, addressUnverified: unknown = false): Answer =>
  result({ signIn: signIn(over), addressUnverified, errors: [] });
export const rpcError = (code: unknown, data?: unknown): Answer => (call) => ({
  body: { jsonrpc: '2.0', id: call.id, error: { code, message: 'secret detail', ...(data !== undefined && { data }) } },
});
export const declared = (__typename: string, over: Json = {}): Answer =>
  rpcError(-32009, { errors: [{ __typename, message: 'secret detail', ...over }] });
export const inviteNeeded = (existingAccountProvider: string | null = null) => declared('InviteNeeded', { existingAccountProvider });
export const verifyNeeded = () => declared('VerifiedAddressNeeded');
export const codeRefused = () => declared('CodeRefused');

const DEFAULT_ANSWERS: Record<Method, Answer> = {
  resolveSignIn: lets(),
  useSignInCode: lets(),
  recordVerifiedAddress: result({ addressVerification: null, errors: [] }),
  makeServiceKnown: result({ service: null, errors: [] }),
};

export interface Call {
  method: string;
  path: string;
  verb: string;
  headers: Json;
  body: Json;
  raw: string;
}

let server: Server;
let local: string;
let calls: Call[] = [];
let strays: string[] = [];
let answers: Partial<Record<Method, Answer>> = {};
const tokens = new Set<string>();

/** Starts the stand-in for one test file, and sends global fetch to it. */
export function useFakeService() {
  const realFetch = globalThis.fetch;
  before(async () => {
    server = createServer(async (req, res) => {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body: Json = {};
      try {
        body = JSON.parse(raw);
      } catch {}
      calls.push({ method: body.method, path: req.url!, verb: req.method!, headers: req.headers, body, raw });
      const answer = answers[body.method as Method] ?? DEFAULT_ANSWERS[body.method as Method];
      const reply: Reply = answer ? answer(body) : { status: 404 };
      const send = () => {
        if (reply.hang) return;
        if (reply.drop) return void req.socket.destroy();
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
        if (reply.stall) return void res.write('{"jsonrpc":');
        res.end(reply.text ?? JSON.stringify(reply.body ?? {}));
      };
      if (reply.delay) setTimeout(send, reply.delay);
      else send();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The Action takes https addresses alone, so its calls go to the local server from here.
    globalThis.fetch = async (input: any, init?: RequestInit) => {
      const url: string = input instanceof Request ? input.url : String(input);
      // The token check of one test fetches the local issuer's keys this way.
      if (/^http:\/\/127\.0\.0\.1:\d+\/\.well-known\//.test(url)) return realFetch(input, init);
      if (!url.startsWith(`${BASE}/`)) {
        strays.push(url);
        throw new TypeError('fetch failed');
      }
      const target = local + url.slice(BASE.length);
      return realFetch(input instanceof Request ? new Request(target, input) : target, init);
    };
  });
  after(() => {
    globalThis.fetch = realFetch;
    server.closeAllConnections();
    server.close();
  });
}

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());

/** The call is a POST of one JSON-RPC call, with a token signed for it alone, as the contract says. */
function assertCall(call: Call, from: number, to: number, audience: string) {
  assert.equal(call.verb, 'POST');
  assert.equal(call.path, '/jsonrpc');
  assert.match(call.headers['content-type'], /^application\/json\b/);
  assert.deepEqual(Object.keys(call.body).sort(), ['id', 'jsonrpc', 'method', 'params']);
  assert.equal(call.body.jsonrpc, '2.0');
  assert.ok(['string', 'number'].includes(typeof call.body.id), 'a call needs an id');
  const [scheme, token, ...rest] = String(call.headers.authorization).split(' ');
  assert.deepEqual([scheme, rest], ['Bearer', []]);
  const [header, claims, signature] = token.split('.');
  assert.deepEqual(decode(header), { alg: 'ES256', typ: 'JWT' });
  const { iat, exp, ...named } = decode(claims);
  assert.deepEqual(named, { iss: ISSUER, aud: audience });
  assert.ok(Number.isInteger(iat) && iat >= from && iat <= to, `iat ${iat} isn't now`);
  assert.equal(exp, iat + 60);
  const signed = Buffer.from(`${header}.${claims}`);
  assert.ok(verify('sha256', signed, { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), 'bad signature');
  assert.ok(!tokens.has(token), 'a token was used twice');
  tokens.add(token);
}

// --- Running ---

export interface Options {
  /** The settings object, or the very text to put in SETTINGS. Left out: `settings()`. */
  settings?: Json | string;
  audience?: string;
  /** Runs the file as the package has it. */
  unfilled?: boolean;
  canRedirect?: boolean;
  api?: RunOptions['api'];
  answers?: Partial<Record<Method, Answer>>;
}
export type Went = Outcome & { calls: Call[]; methods: string[] };

/** Values that no log line or reason may hold. */
const PRIVATE = [
  'example.test', '127.0.0.1', '700800900', '900100200', 'person@', 'ap_fake', 'Example service', ADMIN_SCOPE,
  'EDITOR', '01jdq8m2', 'fake-', 'secret detail', 'FAKE-CODE', 'Cabin', JWK.d, JWK.x, JWK.y, 'eyJ', 'auth0-membership-action',
];
export function assertPrivate(text: string) {
  const rest = text.replaceAll(LOGOUT, '');
  for (const value of PRIVATE) assert.ok(!rest.includes(value), `${value} in: ${text}`);
}

export async function go(handler: string, happening: unknown, options: Options = {}): Promise<Went> {
  const set = options.settings ?? settings();
  const audience = options.audience ?? MEMBERSHIP_AUDIENCE;
  const install = options.unfilled ? undefined : { audience, settings: typeof set === 'string' ? set : JSON.stringify(set) };
  calls = [];
  strays = [];
  answers = options.answers ?? {};
  const from = Math.floor(Date.now() / 1000);
  const outcome = await run(handler, happening, { install, canRedirect: options.canRedirect, api: options.api });
  const to = Math.floor(Date.now() / 1000);
  const made = [...calls];
  assert.deepEqual(strays, [], 'a call went somewhere else');
  for (const call of made) assertCall(call, from, to, audience);
  assert.ok(outcome.denials.length <= 1, 'denied more than once');
  assert.ok(outcome.renders.length <= 1, 'more than one form');
  for (const reason of outcome.denials) assertPrivate(reason);
  for (const line of outcome.logs) {
    assertPrivate(line);
    assert.ok(!line.includes('\n'), 'one line each');
    assert.ok(!line.includes(LOGOUT), 'no setting in the log');
  }
  return { ...outcome, calls: made, methods: made.map((call) => call.method) };
}
export const login = (happening: unknown = event(), options?: Options) => go(LOGIN, happening, options);
export const resume = (happening: unknown, options?: Options) => go(CONTINUE, happening, options);

// --- Assertions ---

/** Refused, with no claim and no form, and this many log lines. Gives the reason. */
export function reasonOf({ claims, denials, renders, logs }: Outcome, logged = 0): string {
  assert.equal(denials.length, 1, `expected a refusal; claims ${JSON.stringify(claims)}, ${renders.length} forms`);
  assert.deepEqual({ claims, renders }, { claims: {}, renders: [] });
  assert.equal(logs.length, logged, `log: ${logs.join(' | ')}`);
  return denials[0];
}
/** Let in: claims set, nothing refused or shown, and nothing logged. */
export function claimsOf({ claims, denials, renders, logs }: Outcome, logged = 0, namespace = NS): Json {
  assert.deepEqual({ denials, renders }, { denials: [], renders: [] });
  assert.equal(logs.length, logged, `log: ${logs.join(' | ')}`);
  assert.ok(Object.hasOwn(claims, `${namespace}user_id`), 'no claims');
  return claims;
}
export function assertNothing({ claims, denials, renders, logs, calls }: Went, logged = 0) {
  assert.deepEqual({ claims, denials, renders, calls }, { claims: {}, denials: [], renders: [], calls: [] });
  assert.equal(logs.length, logged, `log: ${logs.join(' | ')}`);
}
export function varsOf({ claims, denials, renders, logs }: Outcome, logged = 0): Json {
  assert.deepEqual({ claims, denials }, { claims: {}, denials: [] });
  assert.equal(logs.length, logged, `log: ${logs.join(' | ')}`);
  assert.equal(renders.length, 1, 'no form');
  const [id, options] = renders[0];
  assert.equal(id, FORM);
  assert.deepEqual(Object.keys(options), ['vars']);
  return options.vars;
}
/** The sign-out address stands in the text as it is, with nothing added to it. */
export function assertSignOut(reason: string) {
  assert.ok(reason.includes(LOGOUT), `no sign-out address in: ${reason}`);
  assert.doesNotMatch(reason.split(LOGOUT)[1], /^[\w/?#&=%]/);
}

// --- One scenario for each ending, for tests that compare reasons ---

export const endings = {
  notOwner: async () => reasonOf(await login(ownerEvent({ user: user() }))),
  settings: async () => reasonOf(await login(event(), { settings: settings({}, { adminScope: undefined }) }), 1),
  returnAddress: async () => reasonOf(await login(event({ client: { client_id: ADMIN_CLIENT } }))),
  identity: async () => reasonOf(await login(event({ user: user({ identities: [] }) }))),
  tryAgain: async () => reasonOf(await login(event(), { answers: { resolveSignIn: rpcError(-32603) } }), 1),
  noAddress: async () =>
    reasonOf(await login(event({ user: user({ email: undefined }) }), { canRedirect: false, answers: { resolveSignIn: verifyNeeded() } })),
  verifiedAddress: async () => reasonOf(await login(event(), { canRedirect: false, answers: { resolveSignIn: verifyNeeded() } })),
  existingAccount: async () =>
    reasonOf(await login(event(), { canRedirect: false, answers: { resolveSignIn: inviteNeeded('oauth2|discord') } })),
  code: async () =>
    reasonOf(await resume(formEvent('code', { fields: { code: CODE } }), { answers: { resolveSignIn: inviteNeeded(), useSignInCode: codeRefused() } })),
  inviteNeeded: async () => reasonOf(await login(event(), { canRedirect: false, answers: { resolveSignIn: inviteNeeded() } })),
  size: async () => {
    const tenancyGroups = Array.from({ length: 200 }, (_, i) => ({ tenantId: `01jdq8m2k4t9v6x3c5b7n0${String(i).padStart(4, '0')}`, name: 'n' }));
    return reasonOf(await login(event(), { answers: { resolveSignIn: lets({ tenancyGroups, defaultTenantId: tenancyGroups[0].tenantId }) } }));
  },
};
