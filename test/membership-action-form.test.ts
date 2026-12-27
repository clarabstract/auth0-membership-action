// When the form is shown, what it is given, and what the continue handler makes of it.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type Answer, assertSignOut, claimsOf, CODE, codeRefused, declared, EMAIL, endings, event, FORM, formEvent, inviteNeeded, type Json,
  lets, login, LOGOUT, type Options, reasonOf, RENEWAL, resume, SENDS, settings, transaction, useFakeService, user,
  varsOf, verifyNeeded, MS_NS, ownerEvent,
} from './support/fixtures.ts';

useFakeService();

const PASSWORD = { user_id: 'auth0|abc' };
const COMMON = ['message_reference', 'provider_name', 'service_name', 'sign_out_address', 'start'];
const sends = (resolveSignIn: Answer): Options => ({ settings: SENDS(), answers: { resolveSignIn } });

describe('the form vars', () => {
  const starts: [string, Json, Options, string[]][] = [
    ['verify', {}, sends(verifyNeeded()), ['address']],
    ['password', PASSWORD, sends(verifyNeeded()), ['address']],
    ['offer', {}, sends(lets({}, true)), ['address']],
    // message_reference is listed with no exception for start `code`.
    ['code', {}, sends(inviteNeeded()), ['explanation']],
    ['code', PASSWORD, { answers: { resolveSignIn: inviteNeeded() } }, ['explanation']],
  ];
  for (const [start, who, options, more] of starts) {
    it(`starts at ${start} with exactly its vars`, async () => {
      const vars = varsOf(await login(event({ user: user(who) }), options));
      assert.deepEqual(Object.keys(vars).sort(), [...COMMON, ...more].sort());
      assert.equal(vars.start, start);
      assert.equal(vars.service_name, 'Example service');
      assert.equal(vars.sign_out_address, LOGOUT);
      if (start !== 'code') assert.equal(vars.address, EMAIL);
      assert.equal(typeof vars.message_reference, 'string');
      assert.ok(vars.message_reference.length >= 16, vars.message_reference);
    });
  }

  it('makes a new message_reference each time', async () => {
    const references = new Set<string>();
    for (let time = 0; time < 5; time++) references.add(varsOf(await login(event(), sends(verifyNeeded()))).message_reference);
    assert.equal(references.size, 5);
  });

  for (const [user_id, name] of [
    ['google-oauth2|1', /^Google$/],
    ['oauth2|discord|1', /^Discord$/],
    ['auth0|1', /^an email address and a password$/i],
    ['github|1', /^another provider$/],
    ['oauth2|fake-other|1', /^another provider$/],
    ['fake-nothing', /^another provider$/],
  ] as const) {
    it(`calls the provider of ${user_id} ${name}`, async () => {
      const vars = varsOf(await login(event({ user: user({ user_id }) }), sends(inviteNeeded())));
      assert.match(vars.provider_name, name);
    });
  }

  it('explains with a fixed text, naming the provider of an account that is there', async () => {
    const explain = async (provider: string | null, who: Json = {}) =>
      varsOf(await login(event({ user: user(who) }), sends(inviteNeeded(provider)))).explanation as string;
    const plain = await explain(null);
    assert.match(plain, /can.t use|cannot use/i);
    assert.doesNotMatch(plain, /already/i);
    assert.equal(plain, await explain(null, { user_id: 'google-oauth2|111', email: 'x@other.test' }));
    const absent = await login(event(), sends(declared('InviteNeeded')));
    assert.equal(varsOf(absent).explanation, plain);
    for (const [provider, name] of [
      ['google-oauth2', /Google/],
      ['oauth2|discord', /Discord/],
      ['auth0', /email address and a password/i],
      ['fake-secret-provider', /another provider/i],
    ] as const) {
      const text = await explain(provider);
      assert.match(text, /already/i);
      assert.match(text, name);
      assert.match(text, /code/i);
      assert.doesNotMatch(text, /fake-|oauth2|@/);
    }
  });

  it('shows the code screen whether or not messages can be sent, and with no address', async () => {
    for (const set of [SENDS(), settings()]) {
      const vars = varsOf(await login(event({ user: user({ email: undefined }) }), { settings: set, answers: { resolveSignIn: inviteNeeded() } }));
      assert.deepEqual(Object.keys(vars).sort(), [...COMMON, 'explanation'].sort());
    }
  });
});

describe('when no form is shown', () => {
  const cannot: [string, Json, Options][] = [
    ['canRedirect is false', {}, { canRedirect: false }],
    ['canRedirect gives something else than true', {}, { api: { redirect: { canRedirect: () => 'yes' } } }],
    ['it is a renewal', { transaction: RENEWAL }, {}],
    ['it is a password grant', { transaction: transaction({ protocol: 'oauth2-password' }) }, {}],
    ['it is implicit', { transaction: transaction({ protocol: 'oidc-implicit-profile' }) }, {}],
  ];
  for (const [what, over, options] of cannot) {
    it(`ends by the answer when ${what}`, async () => {
      for (const [resolveSignIn, ending] of [
        [inviteNeeded(), endings.inviteNeeded],
        [inviteNeeded('oauth2|discord'), endings.existingAccount],
        [verifyNeeded(), endings.verifiedAddress],
      ] as const) {
        const outcome = await login(event(over), { ...options, ...sends(resolveSignIn) });
        assert.equal(reasonOf(outcome), await ending());
      }
      claimsOf(await login(event(over), { ...options, ...sends(lets({}, true)) }));
    });
  }

  it('offers nothing and verifies nothing without messages', async () => {
    claimsOf(await login(event(), { answers: { resolveSignIn: lets({}, true) } }));
    assert.equal(reasonOf(await login(event(), { answers: { resolveSignIn: verifyNeeded() } })), await endings.verifiedAddress());
  });

  it('lets in without a form when the address needs nothing', async () => {
    claimsOf(await login(event(), sends(lets({}, false))));
  });

  it('refuses for no address before anything about verifying', async () => {
    for (const set of [SENDS(), settings()]) {
      for (const email of [undefined, '']) {
        const who = user({ email });
        const options = { settings: set, answers: { resolveSignIn: verifyNeeded() } };
        for (const outcome of [await login(event({ user: who }), options), await resume(formEvent('code', { user: who }), options)]) {
          assert.equal(reasonOf(outcome), await endings.noAddress());
        }
      }
    }
  });
});

describe('the reason for an address that needs verifying', () => {
  const reason = async (who: Json, set: Json = SENDS()) =>
    reasonOf(await login(event({ user: user(who) }), { settings: set, canRedirect: false, answers: { resolveSignIn: verifyNeeded() } }));

  it('names the provider, and says to verify, sign out and sign in again', async () => {
    for (const [user_id, name] of [['google-oauth2|1', /Google/], ['oauth2|discord|1', /Discord/], ['github|1', /another provider/i]] as const) {
      const text = await reason({ user_id });
      assert.match(text, name);
      assert.match(text, /again/i);
      assertSignOut(text);
    }
  });

  it('asks a password account to sign in again and type the code, when messages can be sent', async () => {
    const text = await reason(PASSWORD);
    assert.match(text, /code/i);
    assert.match(text, /again/i);
    assertSignOut(text);
    assert.notEqual(text, await reason({}));
  });

  it('says only that it cannot be used yet when they cannot', async () => {
    const text = await reason(PASSWORD, settings());
    assert.match(text, /can.t be used|cannot be used|not .*yet/i);
    assert.match(text, /another way/i);
    assert.doesNotMatch(text, /code|message|send/i);
    assertSignOut(text);
    assert.notEqual(text, await reason(PASSWORD));
  });
});

describe('the continue handler: the start', () => {
  for (const start of ['verify', 'password', undefined, '', 'Code', 'other', 5]) {
    it(`start ${JSON.stringify(start)} without a verified address is refused, asking nobody`, async () => {
      for (const resolveSignIn of [lets(), inviteNeeded()]) {
        for (const email of [EMAIL, undefined]) {
          const outcome = await resume(formEvent(start, { fields: { code: CODE }, user: user({ email }) }), sends(resolveSignIn));
          assert.deepEqual(outcome.calls, []);
          // With no address there is no answer either, so only the form's own refusal applies.
          if (email) assert.equal(reasonOf(outcome), await endings.verifiedAddress());
          else reasonOf(outcome);
        }
      }
    });
  }

  for (const start of ['code', 'offer']) {
    it(`start ${start} gets in whatever was done with the form`, async () => {
      for (const over of [{}, { fields: { code: CODE } }, { fields: { code: 'x'.repeat(300) } }, { vars: { verified_address: 'x@other.test' } }]) {
        const outcome = await resume(formEvent(start, over), sends(lets({}, true)));
        claimsOf(outcome);
        assert.deepEqual(outcome.methods, ['resolveSignIn']);
      }
    });
  }

  for (const start of ['verify', 'password']) {
    it(`start ${start} with a verified address records it and gets in`, async () => {
      const outcome = await resume(formEvent(start, { vars: { verified_address: EMAIL } }), sends(lets()));
      claimsOf(outcome);
      assert.deepEqual(outcome.methods, ['recordVerifiedAddress', 'resolveSignIn']);
    });
  }

  // "Otherwise nothing was typed or verified": read as including vars.start, so the start can't be told.
  for (const [what, prompt] of [
    ['another form', { id: 'ap_other', fields: { code: CODE }, vars: { start: 'code', verified_address: EMAIL } }],
    ['a prompt with no id', { fields: { code: CODE }, vars: { start: 'code' } }],
    ['no prompt', undefined],
    ['no vars', { id: FORM, fields: { code: CODE } }],
  ] as const) {
    it(`refuses ${what}, asking nobody`, async () => {
      const outcome = await resume(event({ prompt }), sends(lets()));
      assert.equal(reasonOf(outcome), await endings.verifiedAddress());
      assert.deepEqual(outcome.calls, []);
    });
  }
});

describe('the continue handler: what counts as verified', () => {
  const not: [string, Json, Options?][] = [
    ['absent', {}],
    ['another address', { vars: { verified_address: 'other@example.test' } }],
    ['in other case', { vars: { verified_address: EMAIL.toUpperCase() } }],
    ['with a space', { vars: { verified_address: `${EMAIL} ` } }],
    ['true', { vars: { verified_address: true } }],
    ['the address of vars, not verified_address', { vars: { address: EMAIL } }],
    ['typed in a field', { fields: { verified_address: EMAIL, start: 'code', 'vars.verified_address': EMAIL } }],
    ['right, but messages cannot be sent', { vars: { verified_address: EMAIL } }, {}],
  ];
  for (const [what, over, options] of not) {
    it(`${what}: not verified`, async () => {
      const set = options ?? { settings: SENDS() };
      const refused = await resume(formEvent('password', over), set);
      assert.equal(reasonOf(refused), await endings.verifiedAddress());
      assert.deepEqual(refused.calls, []);
      const skipped = await resume(formEvent('offer', over), set);
      claimsOf(skipped);
      assert.deepEqual(skipped.methods, ['resolveSignIn']);
    });
  }

  it('takes the start from vars alone, never from a field', async () => {
    for (const start of ['code', 'offer']) {
      const outcome = await resume(event({ prompt: { id: FORM, fields: { start, code: CODE }, vars: {} } }), sends(lets()));
      assert.equal(reasonOf(outcome), await endings.verifiedAddress());
      assert.deepEqual(outcome.calls, []);
    }
  });

  it('never counts when there is no address', async () => {
    for (const vars of [{}, { verified_address: undefined }, { verified_address: '' }]) {
      const outcome = await resume(formEvent('verify', { vars, user: user({ email: vars.verified_address }) }), sends(lets()));
      reasonOf(outcome);
      assert.deepEqual(outcome.calls, []);
    }
  });

  it('records it at any start, once', async () => {
    for (const start of ['code', 'offer', 'verify', 'password', undefined]) {
      const outcome = await resume(formEvent(start, { vars: { verified_address: EMAIL } }), sends(lets()));
      claimsOf(outcome);
      assert.deepEqual(outcome.methods, ['recordVerifiedAddress', 'resolveSignIn']);
    }
  });
});

describe('the continue handler: the code', () => {
  const typed = (code: unknown, answers: Options['answers'] = {}, start = 'code') =>
    resume(formEvent(start, { fields: { code } }), { answers: { resolveSignIn: inviteNeeded(), ...answers } });

  it('lets a good code in', async () => {
    const outcome = await typed(CODE);
    claimsOf(outcome);
    assert.deepEqual(outcome.methods, ['resolveSignIn', 'useSignInCode']);
  });

  it('takes white space off, and nothing else', async () => {
    const outcome = await typed(' \t\r\n ab cd-EF \u00a0');
    assert.equal(outcome.calls[1].body.params.code, 'ab cd-EF');
  });

  for (const code of [undefined, '', '   ', '\t\n']) {
    it(`counts ${JSON.stringify(code) ?? 'none'} as not typed`, async () => {
      const outcome = await typed(code);
      assert.equal(reasonOf(outcome), await endings.inviteNeeded());
      assert.deepEqual(outcome.methods, ['resolveSignIn']);
    });
  }

  it('sends one of 200 characters, spaces around it not counted', async () => {
    const outcome = await typed(`   ${'a'.repeat(200)}  `);
    claimsOf(outcome);
    assert.equal(outcome.calls[1].body.params.code, 'a'.repeat(200));
  });

  it('refuses one over 200 characters without sending it, as a refused code', async () => {
    const outcome = await typed('a'.repeat(201));
    assert.equal(reasonOf(outcome), await endings.code());
    assert.deepEqual(outcome.methods, ['resolveSignIn']);
  });

  it('refuses a refused code', async () => {
    const outcome = await typed(CODE, { useSignInCode: codeRefused() });
    assert.equal(reasonOf(outcome), await endings.code());
    assert.deepEqual(outcome.methods, ['resolveSignIn', 'useSignInCode']);
  });

  it('tells nothing about the code when an account is there', async () => {
    const answers = { resolveSignIn: inviteNeeded('oauth2|discord'), useSignInCode: codeRefused() };
    for (const code of [undefined, CODE, 'a'.repeat(201)]) {
      assert.equal(reasonOf(await typed(code, answers)), await endings.existingAccount());
    }
    claimsOf(await typed(CODE, { resolveSignIn: inviteNeeded('google-oauth2') }));
  });

  it('goes by the answer to useSignInCode', async () => {
    for (const resolveSignIn of [inviteNeeded(), inviteNeeded('google-oauth2')]) {
      const outcome = await typed(CODE, { resolveSignIn, useSignInCode: verifyNeeded() });
      assert.equal(reasonOf(outcome), await endings.verifiedAddress());
    }
  });

  it('uses no code unless the answer is InviteNeeded', async () => {
    const outcome = await typed(CODE, { resolveSignIn: verifyNeeded() });
    assert.equal(reasonOf(outcome), await endings.verifiedAddress());
    assert.deepEqual(outcome.methods, ['resolveSignIn']);
  });

  it('uses a code typed after a message code, at any start', async () => {
    const outcome = await resume(formEvent('verify', { fields: { code: CODE }, vars: { verified_address: EMAIL } }), sends(inviteNeeded()));
    claimsOf(outcome);
    assert.deepEqual(outcome.methods, ['recordVerifiedAddress', 'resolveSignIn', 'useSignInCode']);
  });

  it('never shows a form, whatever the answer and whether it could', async () => {
    // run-action gives the continue handler no api.prompt and no api.redirect.
    for (const resolveSignIn of [inviteNeeded(), verifyNeeded(), lets({}, true)]) {
      const outcome = await resume(formEvent('code'), sends(resolveSignIn));
      assert.deepEqual(outcome.renders, []);
    }
  });
});

describe('the logo address', () => {
  const LINE = 'Membership Action: settings not in their form: membershipService logoAddress.';
  const START = 'https://pictures.example.test/';
  const longest = START + 'a'.repeat(500 - START.length);
  const set = (logoAddress: unknown, sendsMessages = true) => settings({ sendsMessages, logoAddress });
  const shown = async (logoAddress: unknown, sendsMessages = true, logged = 0, resolveSignIn = inviteNeeded()) => {
    const outcome = await login(event(), { settings: set(logoAddress, sendsMessages), answers: { resolveSignIn } });
    return { vars: varsOf(outcome, logged), logs: outcome.logs };
  };

  for (const good of [`${START}logo.png`, `${START}a%20b.jpg?w=64&v=2#x|~`, longest]) {
    it(`passes ${good.slice(0, 60)} to the form at every start`, async () => {
      for (const resolveSignIn of [verifyNeeded(), inviteNeeded(), lets({}, true)]) {
        assert.equal((await shown(good, true, 0, resolveSignIn)).vars.logo_address, good);
      }
      assert.equal((await shown(good, false)).vars.logo_address, good);
    });
  }

  it('is left out, with no line, when there is none', async () => {
    assert.ok(!('logo_address' in (await shown(undefined)).vars));
  });

  const bad: [string, unknown][] = [
    ['http', 'http://pictures.example.test/logo.png'],
    ['data', 'data:image/png;base64,AAAA'],
    ['another case of https', 'HTTPS://pictures.example.test/logo.png'],
    ['no host', 'https://'],
    ['empty', ''],
    ['too long', `${longest}a`],
    ['a space', `${START}a b.png`],
    ['a space in front', ` ${START}logo.png`],
    ['a line break', `${START}logo.png\n`],
    ['a control character', `${START}a\u007f.png`],
    ...['"', "'", '`', '<', '>', '\\', '{', '}'].map((c): [string, unknown] => [`the character ${c}`, `${START}a${c}b.png`]),
    ['not ASCII', `${START}caf\u00e9.png`],
    ['null', null],
    ['a number', 5],
    ['true', true],
    ['a list', [`${START}logo.png`]],
    ['an object', { href: `${START}logo.png` }],
  ];
  for (const [name, value] of bad) {
    it(`counts one with ${name} as left out, and logs the field alone`, async () => {
      // `go` also checks that no line holds a value from the settings.
      const { vars, logs } = await shown(value, true, 1);
      assert.ok(!('logo_address' in vars));
      assert.deepEqual(logs, [LINE]);
      assert.ok(!('logo_address' in (await shown(value, false)).vars));
    });
  }

  it('logs nothing when no form is shown, and stops nobody', async () => {
    const options = { settings: set('http://pictures.example.test/logo.png') };
    claimsOf(await login(event(), options));
    claimsOf(await login(event({ transaction: RENEWAL }), options));
    claimsOf(await resume(formEvent('offer'), options));
    claimsOf(await login(event(), { ...options, canRedirect: false, answers: { resolveSignIn: lets({}, true) } }));
    reasonOf(await login(event(), { ...options, canRedirect: false, answers: { resolveSignIn: inviteNeeded() } }));
    claimsOf(await login(ownerEvent(), options), 0, MS_NS);
  });
});
