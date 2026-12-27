// Settings faults, the return and admin scope rules, the identity check, and which ending comes first.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ADMIN_CLIENT, ADMIN_PAGE, ADMIN_SCOPE, AUDIENCE, assertSignOut, BASE, claimsOf, CODE, endings, event, FORM, formEvent,
  JWK, type Json, KEY, login, LOGOUT, NS, OTHER_AUDIENCE, otherEntry, ownerEvent, reasonOf,
  RENEWAL, resume, SCRIPTS, serviceEntry, settings, transaction, useFakeService, user,
} from './support/fixtures.ts';

useFakeService();

const show = (value: unknown) => (value === undefined ? 'missing' : JSON.stringify(value).slice(0, 50));
const otherEvent = () => event({ resource_server: { identifier: OTHER_AUDIENCE } });

/** Refused as "denied: settings", with nothing called, at a login, a renewal and after the form. */
async function assertSettingsFault(set: Json, field: RegExp, over: Json = {}, audience?: string) {
  const expected = await endings.settings();
  for (const outcome of [
    await login(event(over), { settings: set, audience }),
    await login(event({ transaction: RENEWAL, ...over }), { settings: set, audience }),
    await resume(formEvent('code', over), { settings: set, audience }),
  ]) {
    assert.equal(reasonOf(outcome, 1), expected);
    assert.deepEqual(outcome.calls, []);
    assert.match(outcome.logs[0], field);
  }
}

const NAMESPACES_BAD = [
  undefined, null, 5, '', 'x', 'http://service.example.test/', 'https://service.example.test', 'https://service.example.test/claims',
  'https://service.example.test/?a=1/', 'https://service.example.test/?', 'https://service.example.test/#/', 'https://Service.example.test/',
  'https://service.example.test:443/', 'https://service.example.test/a/../b/', ' https://service.example.test/',
  'https://auth0.com/', 'https://tenant.eu.auth0.com/', 'https://auth0.com./', 'https://a.webtask.io/', 'https://webtask.run/',
];
const NAMESPACES_GOOD = ['https://service.example.test/a/b/', 'https://notauth0.com/', 'https://service.example.test:8443/'];
const ROLES_BAD = [
  undefined, 'CHAT', {}, [], ['EDITOR'], ['chat'], ['CHAT', 'CHAT'], ['CHAT', 'A', 'A'], ['CHAT', ''], ['CHAT', '1A'], ['CHAT', '_A'],
  ['CHAT', 'A-B'], ['CHAT', 'A B'], ['CHAT', 'É'], ['CHAT', 'A'.repeat(65)], ['CHAT', 5], ['CHAT', null],
  ['CHAT', ...Array.from({ length: 64 }, (_, i) => `R${i}`)],
];
const ROLES_GOOD = [['CHAT'], ['CHAT', 'a'.repeat(64)], ['CHAT', 'chat', 'a_1'], ['CHAT', ...Array.from({ length: 63 }, (_, i) => `R${i}`)]];

const SERVICE_FIELDS: Record<string, { bad: unknown[]; good: unknown[] }> = {
  name: {
    bad: [undefined, 5, '', 'a'.repeat(65), ' a', 'a ', '\ta', 'a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\u2028b', 'a\u2029b', '\u00a0a'],
    // 64 characters outside the BMP: a "character" is read here as a code point.
    good: ['a', 'a'.repeat(64), 'Two words, Ünï ☃', '😀'.repeat(64)],
  },
  claimNamespace: { bad: NAMESPACES_BAD, good: NAMESPACES_GOOD },
  roles: { bad: ROLES_BAD, good: ROLES_GOOD },
  adminScope: { bad: [undefined, 5, '', 'a b', 'a\tb', ' a', ['x']], good: ['x', 'a:b/c.d'] },
  adminPagesClientId: { bad: [undefined, 5, ''], good: ['x'] },
  // May be left out, but null is not "in this form".
  adminPageAddress: { bad: [null, 5, '', 'http://service.example.test/admin/'], good: [undefined, 'https://x.example.test/a?b'] },
  scriptsAddress: {
    bad: [undefined, 5, '', 'https://127.0.0.1:1/', 'http://127.0.0.1/signed-in', 'http://localhost:1/', 'http://127.0.0.2:1/', 'http://127.0.0.1:1@elsewhere.example.test/'],
    good: ['http://127.0.0.1:1', 'http://127.0.0.1:65535/a/b'],
  },
};

describe("a service's settings", () => {
  for (const [field, { bad, good }] of Object.entries(SERVICE_FIELDS)) {
    for (const value of bad) {
      it(`${field} ${show(value)} is at fault, for its own service alone`, async () => {
        const set = settings({}, { [field]: value }, [otherEntry()]);
        await assertSettingsFault(set, new RegExp(field));
        claimsOf(await login(otherEvent(), { settings: set }), 0, 'https://other.example.test/');
      });
    }
    for (const value of good) {
      it(`${field} ${show(value)} is in order`, async () => {
        const set = settings({}, { [field]: value });
        const namespace = field === 'claimNamespace' ? (value as string) : NS;
        claimsOf(await login(event(), { settings: set }), 0, namespace);
      });
    }
  }

  // A string that can be read, though not in the field's form, is read as that service's fault.
  for (const audience of ['a b', 'https://service.example.test/\n', 'x'.repeat(501)]) {
    it(`an audience ${show(audience)} is at fault`, async () => {
      const over = { resource_server: { identifier: audience } };
      await assertSettingsFault(settings({}, { audience }), /audience/, over);
    });
  }

  it('an audience of 500 characters is in order', async () => {
    const audience = 'a'.repeat(500);
    claimsOf(await login(event({ resource_server: { identifier: audience } }), { settings: settings({}, { audience }) }));
  });

  it('two entries with one audience are both at fault, and the others go on', async () => {
    for (const second of [serviceEntry(), serviceEntry({ name: 'Second', claimNamespace: 'https://second.example.test/' }), { audience: AUDIENCE }]) {
      const set = settings({}, {}, [second, otherEntry()]);
      await assertSettingsFault(set, /audience/);
      claimsOf(await login(otherEvent(), { settings: set }), 0, 'https://other.example.test/');
    }
  });

  for (const entry of [null, 5, 'x', [], {}, { audience: 5 }, { audience: null }]) {
    it(`an entry ${show(entry)} belongs to no service, and changes nothing`, async () => {
      const set = settings({}, {}, [entry]);
      claimsOf(await login(event(), { settings: set }));
      const unlisted = await login(otherEvent(), { settings: set });
      assert.deepEqual([unlisted.claims, unlisted.denials, unlisted.logs, unlisted.calls], [{}, [], [], []]);
    });
  }

  it('ignores fields nobody named', async () => {
    const set = { ...settings({ note: 'x' }, { note: { any: 1 } }), note: 'x' };
    claimsOf(await login(event(), { settings: set }));
  });
});

describe("the membership service's settings, when asking", () => {
  const FIELDS: Record<string, { bad: unknown[]; good: unknown[] }> = {
    tokenIssuer: {
      bad: [undefined, null, 5, '', 'http://sign-in.example.test/', 'https://sign-in.example.test', 'https://sign-in.example.test/path/',
        'https://sign-in.example.test/?a', 'https://sign-in.example.test//'],
      good: ['https://id.example.test/'],
    },
    address: {
      bad: [undefined, 5, '', 'http://members.example.test', `${BASE}/path`, `${BASE}/path/`, `${BASE}?a`, `${BASE}#a`],
      good: [BASE, `${BASE}/`],
    },
    signInFormId: { bad: [undefined, 5, '', 'a b', 'a.b', 'a/b', 'é'], good: ['A_z-9'] },
    sendsMessages: { bad: [undefined, null, 'false', 'true', 0, 1], good: [true, false] },
  };
  for (const [field, { bad, good }] of Object.entries(FIELDS)) {
    for (const value of bad) {
      it(`${field} ${show(value)} refuses sign-ins to services`, async () => {
        await assertSettingsFault(settings({ [field]: value }), new RegExp(field));
      });
    }
    for (const value of good) {
      it(`${field} ${show(value)} is in order`, async () => {
        const outcome = await login(event(), { settings: settings({ [field]: value }) });
        claimsOf(outcome);
        // An address with or without its slash goes to the same place: go() checks the path is /jsonrpc.
        assert.equal(outcome.calls[0].path, '/jsonrpc');
      });
    }
  }

  for (const membershipService of [undefined, null, 5, []]) {
    it(`membershipService ${show(membershipService)} refuses sign-ins to services`, async () => {
      await assertSettingsFault({ ...settings(), membershipService }, /membershipService|tokenIssuer/);
    });
  }

  const OWNERS_ALONE: Json[] = [
    { claimNamespace: undefined }, { claimNamespace: 5 }, { roles: [] }, { adminPagesClientId: undefined },
    { adminPageAddress: 'x' }, { owner: undefined }, { owner: { auth0UserId: 'x' } },
    { claimNamespace: undefined, roles: undefined, adminPagesClientId: undefined, adminPageAddress: undefined, owner: undefined },
  ];
  for (const over of OWNERS_ALONE) {
    it(`a fault only the owner's way uses changes nothing: ${show(over)}`, async () => {
      claimsOf(await login(event(), { settings: settings(over) }));
    });
  }

  it('refuses when MEMBERSHIP_AUDIENCE is empty', async () => {
    await assertSettingsFault(settings(), /MEMBERSHIP_AUDIENCE/, {}, '');
  });
});

describe('the signing key', () => {
  const bad: [string, unknown][] = [
    ['not set', undefined],
    ['empty', ''],
    ['not JSON', 'not json'],
    ['a number', '5'],
    ['null', 'null'],
    ['an empty object', '{}'],
    ['an array', `[${KEY}]`],
    ['an RSA key', JSON.stringify({ ...JWK, kty: 'RSA' })],
    ['of another kty case', JSON.stringify({ ...JWK, kty: 'ec' })],
    ['on another curve', JSON.stringify({ ...JWK, crv: 'P-384' })],
    ...['kty', 'crv', 'x', 'y', 'd'].map((field): [string, string] => [`without ${field}`, JSON.stringify({ ...JWK, [field]: undefined })]),
    ...['x', 'y', 'd'].map((field): [string, string] => [`with ${field} empty`, JSON.stringify({ ...JWK, [field]: '' })]),
    ...['x', 'y', 'd'].map((field): [string, string] => [`with ${field} a number`, JSON.stringify({ ...JWK, [field]: 5 })]),
    ['one the runtime cannot load', JSON.stringify({ ...JWK, x: 'AAAA', y: 'AAAA', d: 'AAAA' })],
  ];
  for (const [what, value] of bad) {
    it(`${what}: denied, and only the log names it`, async () => {
      await assertSettingsFault(settings(), /MEMBERSHIP_SIGNING_KEY/, { secrets: { MEMBERSHIP_SIGNING_KEY: value } });
    });
  }

  for (const [field, value] of Object.entries({ kid: 'fake-kid', alg: 'ES384', use: 'enc', key_ops: ['verify'], ext: false, note: 1 })) {
    it(`ignores another field in it: ${field}`, async () => {
      const secrets = { MEMBERSHIP_SIGNING_KEY: JSON.stringify({ ...JWK, [field]: value }) };
      claimsOf(await login(event({ secrets })));
    });
  }

  it('is loaded so that it cannot be read out again', async (t) => {
    const spy = t.mock.method(crypto.subtle, 'importKey');
    claimsOf(await login());
    const loads = spy.mock.calls.filter((call) => (call.arguments[1] as any)?.d !== undefined);
    assert.ok(loads.length > 0, 'the private key was not loaded through crypto.subtle');
    for (const call of loads) assert.equal(call.arguments[3], false, 'extractable');
  });
});

describe('the settings reason', () => {
  it('says it is not set up right and to tell the owner, and names no field', async () => {
    const reason = await endings.settings();
    assert.match(reason, /set ?up/i);
    assert.match(reason, /owner/i);
    assert.doesNotMatch(reason, /adminScope|claimNamespace|MEMBERSHIP|SETTINGS|https?:/);
  });
});

const viaAdminApp = (over: Json = {}) => ({
  client: { client_id: ADMIN_CLIENT },
  transaction: transaction({ redirect_uri: ADMIN_PAGE, ...over }),
});

/** Refused as "denied: return address", calling nothing and logging nothing, on either handler. */
async function assertReturn(over: Json, set: Json = settings()) {
  const expected = await endings.returnAddress();
  for (const outcome of [await login(event(over), { settings: set }), await resume(formEvent('code', over), { settings: set })]) {
    assert.equal(reasonOf(outcome), expected);
    assert.deepEqual(outcome.calls, []);
  }
}

describe('the return rule, for the admin pages\' app', () => {
  for (const response_mode of [undefined, 'query', 'form_post', 'fragment']) {
    it(`lets a login back to the admin page in, response mode ${response_mode}`, async () => {
      claimsOf(await login(event(viaAdminApp({ response_mode }))));
    });
  }
  const bad: [string, Json][] = [
    ['an implicit sign-in', { protocol: 'oidc-implicit-profile' }],
    ['a password sign-in', { protocol: 'oauth2-password' }],
    ['no protocol', { protocol: undefined }],
    ['another return address', { redirect_uri: 'https://elsewhere.example.test/' }],
    ['the address without its slash', { redirect_uri: ADMIN_PAGE.slice(0, -1) }],
    ['the address with a query', { redirect_uri: `${ADMIN_PAGE}?a` }],
    ["the scripts' address", { redirect_uri: SCRIPTS }],
    ['no return address', { redirect_uri: undefined }],
    ['response mode web_message', { response_mode: 'web_message' }],
  ];
  for (const [what, over] of bad) {
    it(`refuses ${what}`, async () => {
      await assertReturn(viaAdminApp(over));
    });
  }

  it('refuses every login through it to a service with no admin page', async () => {
    const set = settings({}, { adminPageAddress: undefined });
    await assertReturn(viaAdminApp(), set);
    await assertReturn(viaAdminApp({ redirect_uri: undefined }), set);
  });

  it("goes by the service's own entry", async () => {
    const set = settings({}, {}, [otherEntry({ adminPageAddress: 'https://other.example.test/admin/', adminPagesClientId: 'fake-other-app' })]);
    await assertReturn(viaAdminApp({ redirect_uri: 'https://other.example.test/admin/' }), set);
  });

  it('has no rule at a renewal, which gets the same claims', async () => {
    const renewal = await login(event({ client: { client_id: ADMIN_CLIENT }, transaction: RENEWAL }));
    assert.deepEqual(claimsOf(renewal), claimsOf(await login()));
  });

  it('has no rule for any other app, or none', async () => {
    for (const client of [{ client_id: ADMIN_CLIENT.toUpperCase() }, { client_id: 'fake-chat-client' }, undefined]) {
      claimsOf(await login(event({ client, transaction: transaction({ redirect_uri: undefined, response_mode: 'web_message' }) })));
    }
  });
});

describe('the admin scope rule', () => {
  for (const list of ['requested_scopes', 'target_scopes']) {
    const asking = (over: Json = {}) => transaction({ requested_scopes: ['openid'], [list]: ['openid', ADMIN_SCOPE], ...over });
    for (const client_id of ['fake-chat-client', ADMIN_CLIENT]) {
      it(`lets ${client_id} ask by ${list} back to the admin page`, async () => {
        claimsOf(await login(event({ client: { client_id }, transaction: asking({ redirect_uri: ADMIN_PAGE }) })));
      });
    }
    it(`lets another app ask by ${list} back to the scripts' address`, async () => {
      claimsOf(await login(event({ transaction: asking({ redirect_uri: SCRIPTS }) })));
    });
    for (const [what, over] of [
      ['another return address', { redirect_uri: 'https://app.example.test/callback' }],
      ['no return address', { redirect_uri: undefined }],
      ["the scripts' address with something added", { redirect_uri: `${SCRIPTS}/x` }],
      ['a password sign-in', { redirect_uri: ADMIN_PAGE, protocol: 'oauth2-password' }],
      ['an implicit sign-in', { redirect_uri: SCRIPTS, protocol: 'oidc-implicit-profile' }],
    ] as const) {
      it(`refuses asking by ${list} with ${what}`, async () => {
        await assertReturn({ transaction: asking(over) });
      });
    }
    it(`refuses asking by ${list} with no return address when the service has no admin page`, async () => {
      await assertReturn({ transaction: asking({ redirect_uri: undefined }) }, settings({}, { adminPageAddress: undefined }));
    });
    it(`has no rule at a renewal that lists it in ${list}`, async () => {
      claimsOf(await login(event({ transaction: { ...RENEWAL, [list]: [ADMIN_SCOPE] } })));
    });
  }

  it('compares the scope whole and exactly', async () => {
    claimsOf(await login(event({ transaction: transaction({ requested_scopes: [`${ADMIN_SCOPE}:x`, 'Example:admin', 'example'] }) })));
  });

  for (const [what, over] of [
    ['both lists missing', { requested_scopes: undefined }],
    ['both lists strings', { requested_scopes: 'openid', target_scopes: ADMIN_SCOPE }],
    ['a password sign-in with no scope', { protocol: 'oauth2-password', requested_scopes: [], target_scopes: [] }],
    ['a password sign-in with one empty list', { protocol: 'oauth2-password', requested_scopes: [] }],
    ['an implicit sign-in with no scope', { protocol: 'oidc-implicit-profile', requested_scopes: [] }],
    ['no protocol and no scope', { protocol: undefined, requested_scopes: [] }],
  ] as const) {
    it(`refuses ${what}`, async () => {
      await assertReturn({ transaction: transaction(over) });
    });
  }

  for (const [what, over] of [
    ['a browser sign-in with no scope', { requested_scopes: [] }],
    ['only the target list', { requested_scopes: undefined, target_scopes: [] }],
    ['a password sign-in that names a scope', { protocol: 'oauth2-password', requested_scopes: ['openid'] }],
    ['a password sign-in that names one in the target list', { protocol: 'oauth2-password', requested_scopes: [], target_scopes: ['x'] }],
  ] as const) {
    it(`lets in ${what}`, async () => {
      claimsOf(await login(event({ transaction: transaction(over) })));
    });
  }

  it('says to start from the service\'s own page or program', async () => {
    const reason = await endings.returnAddress();
    assert.match(reason, /not allowed|isn.t allowed/i);
    assert.match(reason, /page|program/i);
  });
});

const IDENTITIES: [string, Json | undefined][] = [
  ['no user ID', user({ user_id: undefined })],
  ['an empty user ID', user({ user_id: '' })],
  ['a user ID that is not a string', user({ user_id: 5 })],
  ['two identities', user({ identities: [{}, {}] })],
  ['no identity', user({ identities: [] })],
  ['identities missing', user({ identities: undefined })],
  ['identities that are not an array', user({ identities: { length: 1, 0: {} } })],
  ['no user', undefined],
];

describe('the identity check', () => {
  for (const [what, who] of IDENTITIES) {
    it(`refuses ${what}, without asking`, async () => {
      const expected = await endings.identity();
      for (const outcome of [
        await login(event({ user: who })),
        await login(event({ user: who, transaction: RENEWAL })),
        await resume(formEvent('code', { user: who })),
        await resume(formEvent('verify', { user: who })),
      ]) {
        assert.equal(reasonOf(outcome), expected);
        assert.deepEqual(outcome.calls, []);
      }
    });
  }

  it('says that signing in again will not help and to tell the owner', async () => {
    const reason = await endings.identity();
    assert.match(reason, /(won.t|will not|doesn.t) help/i);
    assert.match(reason, /owner/i);
  });
});

describe('which ending comes first', () => {
  const linked = user({ identities: [{}, {}] });
  const wrongReturn = viaAdminApp({ redirect_uri: 'https://elsewhere.example.test/' });

  it('settings before return address and identity', async () => {
    const set = settings({}, { roles: [] });
    await assertSettingsFault(set, /roles/, { ...wrongReturn, user: linked });
    await assertSettingsFault(settings(), /MEMBERSHIP_SIGNING_KEY/, { ...wrongReturn, user: linked, secrets: {} });
  });

  it('return address before identity, and before the form\'s own refusal', async () => {
    await assertReturn({ ...wrongReturn, user: linked });
    const outcome = await resume(formEvent('verify', wrongReturn));
    assert.equal(reasonOf(outcome), await endings.returnAddress());
  });

  it('identity before the form\'s own refusal', async () => {
    assert.equal(reasonOf(await resume(formEvent('password', { user: linked }))), await endings.identity());
  });

  it('gives every ending a reason of its own', async () => {
    const all: Record<string, string> = {};
    for (const [name, make] of Object.entries(endings)) all[name] = await make();
    const reasons = Object.values(all);
    assert.equal(new Set(reasons).size, reasons.length, JSON.stringify(all, null, 1));
    assert.match(all.noAddress, /(no|not|n.t) .*email address/i);
    assert.match(all.verifiedAddress, /verif|confirm/i);
    assert.match(all.existingAccount, /already/i);
    assert.match(all.existingAccount, /code/i);
    assert.doesNotMatch(all.existingAccount, /Discord/);
    assert.match(all.code, /invite/i);
    assert.match(all.code, /code/i);
    assert.match(all.inviteNeeded, /invite/i);
    assert.match(all.size, /too many/i);
    assert.match(all.size, /owner/i);
    for (const name of ['noAddress', 'verifiedAddress', 'inviteNeeded', 'notOwner']) assertSignOut(all[name]);
    for (const name of ['settings', 'returnAddress', 'identity', 'tryAgain', 'size']) assert.ok(!all[name].includes(LOGOUT), name);
  });

  it('gives an ending the same reason whoever and whatever it is', async () => {
    const who = user({ user_id: 'google-oauth2|111', email: 'another@other.test' });
    assert.equal(reasonOf(await login(ownerEvent({ user: who }))), await endings.notOwner());
    assert.equal(reasonOf(await login(ownerEvent({ user: user({ user_id: 'auth0|1' }) }))), await endings.notOwner());
    assert.equal(reasonOf(await resume(formEvent('code', { user: linked, fields: { code: CODE }, prompt: { id: FORM } }))), await endings.identity());
  });
});
