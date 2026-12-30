// The installed file, the tokens that pass through it, and the owner's way in.
// Expectations come from spec/cli.md, not from the code.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { filled, load, source } from './support/run-action.ts';
import {
  ADMIN_CLIENT, AUDIENCE, assertNothing, assertSignOut, claimsOf, CONTINUE, endings, event, FORM, formEvent, go, type Json,
  KEY, LOGIN, login, LOGOUT, MEMBERSHIP_AUDIENCE, MS_ADMIN_PAGE, MS_NS, OWNER_ID, OWNER_SUB, OWNER_TENANT, ownerEvent,
  reasonOf, RENEWAL, resume, SCRIPTS, serviceEntry, settings, transaction, useFakeService, user,
} from './support/fixtures.ts';

useFakeService();

const OWNER_CLAIMS = {
  [`${MS_NS}user_id`]: OWNER_ID,
  [`${MS_NS}tenants`]: { [OWNER_TENANT]: ['CHAT', 'SCRIPT', 'OWNER'] },
  [`${MS_NS}default_tenant`]: OWNER_TENANT,
  [`${MS_NS}tenant_names`]: { [OWNER_TENANT]: 'Membership' },
};

function assertOwner(outcome: Awaited<ReturnType<typeof login>>) {
  assert.deepEqual(claimsOf(outcome, 0, MS_NS), OWNER_CLAIMS);
  assert.deepEqual(outcome.calls, []);
}

/** An event whose secrets and address may not be read. */
function guarded(happening: Json) {
  const read: string[] = [];
  const trap = (object: Json, key: string) =>
    Object.defineProperty(object, key, {
      enumerable: true,
      get() {
        read.push(key);
        throw new Error('must not be read');
      },
    });
  trap(happening.secrets, 'MEMBERSHIP_SIGNING_KEY');
  if (happening.user) trap(happening.user, 'email');
  return { happening, read };
}

describe('the installed file', () => {
  it('has the four lines of the settings block, once', () => {
    const text = source().replaceAll('\r\n', '\n');
    const block = '// settings: start\nconst MEMBERSHIP_AUDIENCE = "";\nconst SETTINGS = "";\n// settings: end\n';
    assert.equal(text.split(block).length, 2);
    assert.equal(text.split('const MEMBERSHIP_AUDIENCE').length, 2);
    assert.equal(text.split(/const SETTINGS\b/).length, 2);
  });

  it('exports the two handlers and nothing else', () => {
    assert.deepEqual(Object.keys(load()).sort(), [CONTINUE, LOGIN].sort());
  });

  it('is under 100 kB filled in, and loads nothing', () => {
    assert.ok(Buffer.byteLength(filled({ audience: MEMBERSHIP_AUDIENCE, settings: JSON.stringify(settings()) })) < 100_000);
    assert.doesNotMatch(source(), /\brequire\s*\(|\bimport\s*(?:[({*"']|\w+\s+from\b)|\bprocess\./);
  });

  it('holds no ID, address or secret value', () => {
    const text = source();
    assert.doesNotMatch(text, /\b[0-7][0-9a-hjkmnp-tv-z]{25}\b/);
    assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.\w+|google-oauth2\|\d|\bap_[A-Za-z0-9]{8,}|"kty"/);
    const allowed = ['https://', 'http://', 'http://127.0.0.1:', 'https://auth0-membership-action.invalid/'];
    for (const [address] of text.matchAll(/https?:\/\/[^\s'"`<>)\\]*/g)) assert.ok(allowed.includes(address), address);
  });
});

describe('as the package has it', () => {
  for (const identifier of [AUDIENCE, MEMBERSHIP_AUDIENCE, '', undefined]) {
    it(`does nothing to a token for ${JSON.stringify(identifier)}`, async () => {
      for (const [handler, happening] of [
        [LOGIN, event({ resource_server: { identifier } })],
        [CONTINUE, formEvent('code', { resource_server: { identifier } })],
      ] as const) {
        const outcome = await go(handler, happening, { unfilled: true });
        // SETTINGS is empty, so it "can't be read", which is logged.
        assertNothing(outcome, 1);
      }
    });
  }
});

export const UNREADABLE = ['', 'not json', 'null', '[]', '5', '"text"', '{}', '{"services":{}}', '{"membershipService":{}}'];

describe('tokens for anything else pass through', () => {
  const others: [string, Json | undefined][] = [
    ['another API', { identifier: 'https://unlisted.example.test/mcp' }],
    ['a listed audience with a slash added', { identifier: `${AUDIENCE}/` }],
    ['a listed audience in other case', { identifier: AUDIENCE.toUpperCase() }],
    ["the membership service's audience with a slash added", { identifier: `${MEMBERSHIP_AUDIENCE}/` }],
    ['no API at all', undefined],
    ['an API with no identifier', {}],
  ];
  for (const [what, resource_server] of others) {
    it(`leaves a token for ${what} unchanged, even with everything else wrong`, async () => {
      const broken = settings({ address: 5, tokenIssuer: 5, owner: null }, { roles: [] });
      const wrong = { resource_server, secrets: {}, user: user({ identities: [] }), transaction: undefined };
      assertNothing(await login(event(wrong), { settings: broken }));
      assertNothing(await resume(formEvent('verify', wrong), { settings: broken }));
    });
  }

  for (const text of UNREADABLE) {
    it(`sets, refuses and calls nothing, and logs one line, when SETTINGS is ${JSON.stringify(text)}`, async () => {
      for (const identifier of [AUDIENCE, 'https://unlisted.example.test/mcp', undefined]) {
        const resource_server = { identifier };
        assertNothing(await login(event({ resource_server, user: user({ identities: [] }) }), { settings: text }), 1);
        assertNothing(await resume(formEvent('verify', { resource_server }), { settings: text }), 1);
      }
    });
  }
});

describe("the owner's way in", () => {
  it('sets the three claims, calls nothing, shows no form and reads neither the key nor the address', async () => {
    const { happening, read } = guarded(ownerEvent());
    assertOwner(await login(happening));
    assert.deepEqual(read, []);
  });

  it('gets in at a renewal, which has no return address', async () => {
    assertOwner(await login(ownerEvent({ transaction: RENEWAL })));
  });

  for (const response_mode of [undefined, 'query', 'form_post', 'fragment']) {
    it(`gets in with response mode ${response_mode}`, async () => {
      assertOwner(await login(ownerEvent({ transaction: transaction({ redirect_uri: MS_ADMIN_PAGE, response_mode }) })));
    });
  }

  it('has no admin scope rule', async () => {
    const asked = { redirect_uri: MS_ADMIN_PAGE, requested_scopes: undefined };
    assertOwner(await login(ownerEvent({ transaction: transaction(asked) })));
  });

  it('gets in whether or not the address is verified or there at all', async () => {
    for (const over of [{ email_verified: false }, { email: undefined }]) {
      assertOwner(await login(ownerEvent({ user: user({ user_id: OWNER_SUB, ...over }) })));
    }
  });

  const unaffected: [string, Json | string | undefined][] = [
    ['there is no signing key', undefined],
    ['the service entry is at fault', settings({}, { roles: [] })],
    ['services is empty', { ...settings(), services: [] }],
    ['services holds junk', { ...settings(), services: [null, 5, 'x', []] }],
    ['address is at fault', settings({ address: 5 })],
    ['signInFormId is at fault', settings({ signInFormId: '' })],
    ['sendsMessages is at fault', settings({ sendsMessages: 'yes' })],
    ['address, signInFormId and sendsMessages are missing', settings({ address: undefined, signInFormId: undefined, sendsMessages: undefined })],
    ['fields nobody named are there', { ...settings({ note: 1, owner: { auth0UserId: OWNER_SUB, userId: OWNER_ID, tenantId: OWNER_TENANT, note: 2 } }), note: 3 }],
    ["a service has the membership service's audience", settings({}, {}, [serviceEntry({ audience: MEMBERSHIP_AUDIENCE, claimNamespace: 'https://x.example.test/' })])],
  ];
  for (const [what, set] of unaffected) {
    it(`still works when ${what}`, async () => {
      assertOwner(await login(ownerEvent(set === undefined ? { secrets: {} } : {}), { settings: set }));
    });
  }

  it("takes the owner's roles in the order the settings have them", async () => {
    const claims = claimsOf(await login(ownerEvent(), { settings: settings({ roles: ['OWNER', 'CHAT'] }) }), 0, MS_NS);
    assert.deepEqual(claims[`${MS_NS}tenants`], { [OWNER_TENANT]: ['OWNER', 'CHAT'] });
  });

  const other = (over: Json) => ({ user: user({ user_id: OWNER_SUB, ...over }) });
  const at = (over: Json) => ({ transaction: transaction({ redirect_uri: MS_ADMIN_PAGE, ...over }) });
  const failing: [string, Json][] = [
    ['another person', { user: user() }],
    ['a person whose ID starts like the owner\'s', other({ user_id: `${OWNER_SUB}1` })],
    ["the owner's number at another provider", other({ user_id: 'auth0|700800900' })],
    ['no user ID', other({ user_id: undefined })],
    ['a user ID that is not a string', other({ user_id: [OWNER_SUB] })],
    ['no user', { user: undefined }],
    ['another connection', { connection: { name: 'discord' } }],
    ['a connection in other case', { connection: { name: 'Google-OAuth2' } }],
    ['no connection', { connection: undefined }],
    ['two identities', other({ identities: [{}, {}] })],
    ['no identity', other({ identities: [] })],
    ['identities missing', other({ identities: undefined })],
    ['identities that are not an array', other({ identities: { length: 1 } })],
    ['another app', { client: { client_id: 'fake-chat-client' } }],
    ['the app ID in other case', { client: { client_id: ADMIN_CLIENT.toUpperCase() } }],
    ['no app', { client: undefined }],
    ['a return address elsewhere', at({ redirect_uri: 'https://elsewhere.example.test/' })],
    ['a return address without its slash', at({ redirect_uri: MS_ADMIN_PAGE.slice(0, -1) })],
    ['a return address with a query', at({ redirect_uri: `${MS_ADMIN_PAGE}?x=1` })],
    ['the return address for scripts', at({ redirect_uri: SCRIPTS })],
    ['no return address', at({ redirect_uri: undefined })],
    ['response mode web_message', at({ response_mode: 'web_message' })],
    ['an implicit sign-in', at({ protocol: 'oidc-implicit-profile' })],
    ['a password sign-in', at({ protocol: 'oauth2-password' })],
    ['no protocol', at({ protocol: undefined })],
    ['no transaction', { transaction: undefined }],
  ];
  for (const [what, over] of failing) {
    it(`refuses ${what}, with the one reason`, async () => {
      const expected = await endings.notOwner();
      const { happening, read } = guarded(ownerEvent(over));
      assert.equal(reasonOf(await login(happening)), expected);
      assert.deepEqual(read, []);
    });
  }

  it('says that only the owner signs in here, with Google, and where to sign out', async () => {
    const reason = await endings.notOwner();
    assert.match(reason, /only the owner/i);
    assert.match(reason, /Google/);
    assertSignOut(reason);
  });

  const faulty: [string, Json][] = [
    ['claimNamespace missing', { claimNamespace: undefined }],
    ['claimNamespace without its slash', { claimNamespace: 'https://members.example.test' }],
    ['claimNamespace on auth0.com', { claimNamespace: 'https://a.auth0.com/' }],
    ['roles missing', { roles: undefined }],
    ['roles without CHAT', { roles: ['OWNER'] }],
    ['roles with one twice', { roles: ['CHAT', 'CHAT'] }],
    ['adminPagesClientId missing', { adminPagesClientId: undefined }],
    ['adminPagesClientId empty', { adminPagesClientId: '' }],
    ['adminPageAddress missing', { adminPageAddress: undefined }],
    ['adminPageAddress not https', { adminPageAddress: 'http://members.example.test/admin/' }],
    ['owner missing', { owner: undefined }],
    ['owner not an object', { owner: 'x' }],
    ...(
      [
        ['auth0UserId', [undefined, 'google-oauth2|', 'auth0|700800900', 700800900]],
        ['userId', [undefined, 'x', OWNER_ID.toUpperCase(), `8${OWNER_ID.slice(1)}`]],
        ['tenantId', [undefined, '', OWNER_TENANT.slice(1), `${OWNER_TENANT}0`]],
      ] as const
    ).flatMap(([field, values]) =>
      values.map((value): [string, Json] => [
        `owner.${field} ${JSON.stringify(value) ?? 'missing'}`,
        { owner: { auth0UserId: OWNER_SUB, userId: OWNER_ID, tenantId: OWNER_TENANT, [field]: value } },
      ]),
    ),
  ];
  for (const [what, over] of faulty) {
    it(`refuses with ${what}, with the one reason and one log line that names the field`, async () => {
      const expected = await endings.notOwner();
      const outcome = await login(ownerEvent(), { settings: settings(over) });
      assert.equal(reasonOf(outcome, 1), expected);
      assert.deepEqual(outcome.calls, []);
      // Naming `owner` is enough for a fault in one of its parts.
      assert.ok(outcome.logs[0].includes(what.split(/[ .]/)[0]), outcome.logs[0]);
    });
  }

  for (const tokenIssuer of [undefined, 5, 'http://sign-in.example.test/', 'https://sign-in.example.test', 'https://sign-in.example.test/path/']) {
    it(`leaves the sign-out address out of the reason when tokenIssuer is ${tokenIssuer}`, async () => {
      for (const happening of [ownerEvent(), ownerEvent({ user: user() })]) {
        const outcome = await login(happening, { settings: settings({ tokenIssuer }) });
        assert.equal(outcome.denials.length, 1);
        const [reason] = outcome.denials;
        assert.match(reason, /only the owner/i);
        assert.doesNotMatch(reason, /https?:|v2\/logout|sign-in\.example/);
        assert.notEqual(reason, await endings.notOwner());
        assert.deepEqual([outcome.claims, outcome.calls], [{}, []]);
      }
      const outcome = await login(ownerEvent(), { settings: settings({ tokenIssuer }) });
      reasonOf(outcome, 1);
      assert.match(outcome.logs[0], /tokenIssuer/);
    });
  }

  for (const text of UNREADABLE) {
    it(`refuses, and logs one line, when SETTINGS is ${text.slice(0, 40)}`, async () => {
      const outcome = await login(ownerEvent(), { settings: text });
      const reason = reasonOf(outcome, 1);
      assert.match(reason, /only the owner/i);
      assert.ok(!reason.includes(LOGOUT), 'tokenIssuer cannot be read');
      assert.deepEqual(outcome.calls, []);
    });
  }

  // Such a SETTINGS "can't be read" for the other services, but `owner let in` is the first row that
  // applies, and the owner's way uses nothing of `services`. SETTINGS as a whole still can't be read, so it logs.
  for (const services of [undefined, {}, 'x']) {
    it(`lets the owner in when services is ${JSON.stringify(services) ?? 'missing'}`, async () => {
      const outcome = await login(ownerEvent(), { settings: { ...settings(), services } });
      assert.deepEqual([outcome.claims, outcome.denials, outcome.calls], [OWNER_CLAIMS, [], []]);
      assert.equal(outcome.logs.length, 1);
    });
  }

  it('names the field at fault in the one line, also when services is missing', async () => {
    const outcome = await login(ownerEvent(), { settings: { ...settings({ roles: [] }), services: undefined } });
    reasonOf(outcome, 1);
    assert.match(outcome.logs[0], /membershipService roles/);
  });

  for (const membershipService of [undefined, null, 'x', []]) {
    it(`refuses when membershipService is ${JSON.stringify(membershipService) ?? 'missing'}`, async () => {
      const set = { ...settings(), membershipService };
      assert.match(reasonOf(await login(ownerEvent(), { settings: set }), 1), /only the owner/i);
    });
  }

  it('refuses a stranger whatever the service entry with its audience would say', async () => {
    const set = settings({}, {}, [serviceEntry({ audience: MEMBERSHIP_AUDIENCE })]);
    const outcome = await login(ownerEvent({ user: user() }), { settings: set });
    assert.equal(reasonOf(outcome), await endings.notOwner());
    assert.deepEqual(outcome.calls, []);
  });

  // "Anything that throws" is the one reason. Throwing is not in the list of what logs.
  it('refuses with the one reason when something throws', async () => {
    const expected = await endings.notOwner();
    for (const key of ['user', 'connection', 'client', 'transaction']) {
      const happening = ownerEvent();
      Object.defineProperty(happening, key, {
        get() {
          throw new Error('secret detail');
        },
      });
      const outcome = await login(happening);
      assert.equal(outcome.denials[0], expected, key);
      assert.deepEqual([outcome.claims, outcome.calls], [{}, []]);
    }
    const boom = () => {
      throw new Error('secret detail');
    };
    const outcome = await login(ownerEvent(), { api: { accessToken: { setCustomClaim: boom } } });
    assert.deepEqual(outcome.denials, [expected]);
  });

  it('is always refused by the continue handler', async () => {
    const expected = await endings.notOwner();
    for (const start of ['code', 'offer', 'verify', undefined]) {
      const { happening, read } = guarded(ownerEvent({ prompt: { id: FORM, fields: { code: 'x' }, vars: { start } } }));
      const outcome = await resume(happening, { settings: settings({ sendsMessages: true }) });
      assert.equal(reasonOf(outcome), expected);
      assert.deepEqual(outcome.calls, []);
      assert.deepEqual(read, []);
    }
    // With no prompt at all, a renewal, and no key.
    for (const happening of [ownerEvent(), ownerEvent({ transaction: RENEWAL, secrets: { MEMBERSHIP_SIGNING_KEY: KEY } })]) {
      assert.equal(reasonOf(await resume(happening)), expected);
    }
  });
});

describe('the fields of the event it reads', () => {
  const ALLOWED =
    /^(secrets(\.MEMBERSHIP_SIGNING_KEY)?|resource_server(\.identifier)?|user(\.(user_id|email|email_verified|identities(\.length)?))?|connection(\.name)?|client(\.client_id)?|transaction(\.(protocol|redirect_uri|response_mode|(requested|target)_scopes(\..+)?))?|prompt(\.(id|fields(\.code)?|vars(\.(start|verified_address))?))?)$/;

  function watched(value: any, path: string, seen: Set<string>): any {
    if (value === null || typeof value !== 'object') return value;
    return new Proxy(value, {
      get(target, key) {
        if (typeof key !== 'string') return Reflect.get(target, key);
        const next = path ? `${path}.${key}` : key;
        seen.add(next);
        return watched(Reflect.get(target, key), next, seen);
      },
    });
  }

  it('reads only those the contract lists', async () => {
    const seen = new Set<string>();
    const sends = settings({ sendsMessages: true });
    const admin = transaction({ requested_scopes: ['example:admin'], target_scopes: ['x'], redirect_uri: SCRIPTS });
    await login(watched(event({ transaction: admin }), '', seen));
    await resume(watched(formEvent('code', { fields: { code: 'x' }, vars: { verified_address: 'person@example.test' } }), '', seen), { settings: sends });
    await login(watched(ownerEvent(), '', seen));
    assert.deepEqual([...seen].filter((path) => !ALLOWED.test(path)), []);
  });

  it('reads no connection for another service, and no address for the membership service', async () => {
    const seen = new Set<string>();
    await login(watched(event(), '', seen));
    assert.ok(!seen.has('connection'), 'connection read');
    seen.clear();
    await login(watched(ownerEvent(), '', seen));
    assert.ok(!seen.has('user.email') && !seen.has('secrets.MEMBERSHIP_SIGNING_KEY'));
  });
});
