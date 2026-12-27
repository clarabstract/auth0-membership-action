import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { event, inviteNeeded, type Json, lets, login, settings, useFakeService, user, varsOf, verifyNeeded } from './support/fixtures.ts';

const text = readFileSync(new URL('../sign-in-form.json', import.meta.url), 'utf8');
const load = (): Json => JSON.parse(text);

const SEND = '#FLOW-1#';
const CHECK = '#FLOW-2#';
const ENDING = '$ending';
const STARTS = ['verify', 'password', 'code', 'offer'];
const UNKNOWN = [undefined, '', 'CODE', 'Offer', 'other'];

useFakeService();
/** The vars the Action really gives the form, for each start. */
const given: Record<string, string[]> = {};
before(async () => {
  for (const [who, resolveSignIn] of [[{}, verifyNeeded()], [{ user_id: 'auth0|1' }, verifyNeeded()], [{}, inviteNeeded()], [{}, lets({}, true)]] as const) {
    const vars = varsOf(await login(event({ user: user(who) }), { settings: settings({ sendsMessages: true, logoAddress: 'https://pictures.example.test/logo.png' }), answers: { resolveSignIn } }));
    given[vars.start] = Object.keys(vars);
  }
  assert.deepEqual(Object.keys(given).sort(), [...STARTS].sort());
});

/** Every object inside a value, itself included. */
function* within(value: unknown): Generator<Json> {
  if (!value || typeof value !== 'object') return;
  yield value as Json;
  for (const inner of Object.values(value)) yield* within(inner);
}
const strings = (value: unknown) => [...within({ value })].flatMap((o) => Object.values(o)).filter((v) => typeof v === 'string') as string[];
const componentsOf = (node: Json): Json[] => node.config.components ?? [];
const ofType = (node: Json, type: string) => componentsOf(node).filter((c) => c.type === type);
const fieldsOf = (node: Json) => componentsOf(node).filter((c) => c.category === 'FIELD');
const actionsOf = (flow: Json, action: string) => [...within(flow)].filter((o) => o.action === action);
const nodeOf = (file: Json, id: string): Json => file.form.nodes.find((n: Json) => n.id === id) ?? assert.fail(`no node ${id}`);

/** Looks up `{{a.b}}`, `{{a.b ?? c.d}}` and text with such parts in it, as Auth0 documents them. */
function resolve(value: unknown, scope: Json): unknown {
  if (typeof value !== 'string') return value;
  const look = (expression: string) => {
    for (const path of expression.split('??')) {
      assert.match(path.trim(), /^(vars|fields|actions)(\.\w+)+$/, `can't read ${expression}`);
      const found = path.trim().split('.').reduce((at: any, key) => at?.[key], scope);
      if (found !== undefined && found !== null) return found;
    }
  };
  const whole = /^\{\{([^{}]+)\}\}$/.exec(value);
  return whole ? look(whole[1]) : value.replace(/\{\{([^{}]+)\}\}/g, (_, e) => String(look(e) ?? ''));
}
function holds({ operator, operands }: Json, scope: Json): boolean {
  if (operator === 'AND') return operands.every((o: Json) => holds(o, scope));
  if (operator === 'OR') return operands.some((o: Json) => holds(o, scope));
  // Only the two operators that Auth0's own templates have.
  if (operator === 'HAS_NO_VALUE') {
    const value = resolve(operands[0], scope);
    return value === undefined || value === null || value === '';
  }
  assert.equal(operator, 'EQ');
  const [a, b] = operands.map((o: unknown) => resolve(o, scope));
  return a !== undefined && b !== undefined && String(a) === String(b);
}

/** Runs a flow on made-up answers from Auth0, where `STORE_VARS` lists the vars that can't be stored. Gives the message it stops with, if any. */
function runFlow(flow: Json, scope: Json, answers: Record<string, unknown>): string | undefined {
  scope.actions = {};
  const run = (actions: Json[]): string | undefined => {
    for (const { id, action, params, allow_failure } of actions) {
      if (action === 'BOOLEAN_CONDITION') {
        const stopped = run(holds(params.if, scope) ? params.then : params.else);
        if (stopped !== undefined) return stopped;
      } else if (action === 'ERROR_MESSAGE') return params.message;
      else if (action === 'STORE_VARS') {
        if ((answers.STORE_VARS as string[] | undefined)?.some((name) => name in params.vars)) {
          if (!allow_failure) return 'Auth0 error';
        } else for (const key in params.vars) scope.vars[key] = resolve(params.vars[key], scope);
      }
      else if (action === 'MAP_VALUE') scope.actions[id] = { result: params.cases[resolve(params.input, scope) as string] ?? params.fallback };
      else {
        assert.ok(action in answers, `unexpected ${action}`);
        scope.sent.push({ action, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, k === 'body' || k === 'subject' ? v : resolve(v, scope)])) });
        if (answers[action] === 'fails') {
          if (!allow_failure) return 'Auth0 error';
        } else scope.actions[id] = answers[action];
      }
    }
  };
  return run(flow.actions);
}
const scopeOf = (vars: Json = {}, fields: Json = {}): Json =>
  ({ vars: { address: 'person@example.test', message_reference: 'fake-reference', service_name: 'Example', ...vars }, fields, sent: [] });

interface Place { node: string; verified: boolean; path: string[] }
/** Every place a person can get to from a start: a node, and whether a message code was good by then. */
function walk(file: Json, start: string | undefined): Place[] {
  const seen = new Map<string, Place>();
  const queue: Place[] = [{ node: file.form.start.next_node, verified: false, path: [] }];
  for (let place = queue.shift(); place; place = queue.shift()) {
    const key = `${place.node} ${place.verified}`;
    if (seen.has(key)) continue;
    seen.set(key, place);
    if (place.node === ENDING) continue;
    const node = nodeOf(file, place.node);
    const path = [...place.path, node.id];
    const go = (next: string, verified = place!.verified) => queue.push({ node: next, verified, path });
    if (node.type === 'ROUTER') {
      go(node.config.rules.find((r: Json) => holds(r.condition, { vars: { start } }))?.next_node ?? node.config.fallback);
    } else if (node.type === 'FLOW') {
      go(node.config.next_node, place.verified || node.config.flow_id === CHECK);
    } else {
      go(node.config.next_node);
      for (const button of ofType(node, 'JUMP_BUTTON')) go(button.config.next_node);
    }
  }
  return [...seen.values()];
}
const asksForCode = (file: Json, id: string) => id !== ENDING && fieldsOf(nodeOf(file, id)).some((f) => f.id === 'code');

/** What is unsafe about a form, in words. Empty when nothing is. */
function problems(file: Json): string[] {
  const found: string[] = [];
  const { form, flows } = file;
  for (const start of ['verify', 'password', ...UNKNOWN]) {
    for (const { node, verified, path } of walk(file, start)) {
      if (!verified && (node === ENDING || asksForCode(file, node))) found.push(`${start} reaches ${node} with no message code, by ${path.join(' > ')}`);
    }
  }
  const fields = form.nodes.filter((n: Json) => n.type === 'STEP').flatMap(fieldsOf);
  const known = new Set(Object.values(given).flat());
  const typed = [...fields.map((f: Json) => f.id), ...(form.start.hidden_fields ?? []).map((h: Json) => h.key)];
  const stored = [SEND, CHECK].flatMap((id) => actionsOf(flows[id], 'STORE_VARS').flatMap((a) => Object.keys(a.params.vars)));
  for (const id of typed) if (new Set([...known, ...stored, 'verified_address']).has(id)) found.push(`a field is named ${id}`);
  for (const field of fields) if (field.sensitive !== true) found.push(`${field.id} isn't masked`);

  if (stored.filter((name) => name === 'verified_address').length !== 1) found.push('verified_address is not set in exactly one place');
  for (const result of [{ valid: false, result: 'UNEQUAL' }, { valid: false, result: 'EXPIRED' }, { valid: false, result: 'MISSING' }, {}, 'fails', { valid: true }]) {
    for (const messages_sent of [undefined, '1', '4']) {
      const good = (result as Json).valid === true;
      const scope = scopeOf({ messages_sent }, { message_code: '123456', verified_address: 'other@example.test' });
      const stopped = runFlow(flows[CHECK], scope, { VERIFY_CODE: result });
      if ((stopped === undefined) !== good) found.push(`checking goes on after ${JSON.stringify(result)}`);
      if (scope.vars.verified_address !== (good ? 'person@example.test' : undefined)) found.push(`wrong verified_address after ${JSON.stringify(result)}`);
      if (scope.sent.length !== 1 || scope.sent[0].params.reference !== 'fake-reference') found.push('the code is not checked against message_reference');
    }
  }
  for (const start of STARTS) {
    const parts = walk(file, start).filter((p) => p.node !== ENDING).map((p) => nodeOf(file, p.node));
    const run = [...new Set(parts.filter((n) => n.type === 'FLOW').map((n) => n.config.flow_id))].map((id) => flows[id]);
    const there = new Set([...given[start], ...run.flatMap((f) => actionsOf(f, 'STORE_VARS').flatMap((a) => Object.keys(a.params.vars)))]);
    for (const [, name] of JSON.stringify([parts, run]).matchAll(/\bvars\.(\w+)/g)) {
      // Liquid's custom_vars are the email's own.
      if (!there.has(name)) found.push(`${start} reads vars.${name}, which nothing sets`);
    }
  }
  for (const { params } of actionsOf(flows[SEND], 'SEND_EMAIL')) {
    for (const [whole, name] of params.body.matchAll(/\{\{\s*custom_vars\.(\w+)[^}]*\}\}/g)) {
      if (!Object.hasOwn(params.custom_vars, name)) found.push(`the message has no ${name}`);
      if (name !== 'code' && !/\|\s*escape\s*\}\}$/.test(whole)) found.push(`the message shows ${name} unescaped`);
    }
  }
  for (const count of ['0', '5', 'other', -1, true]) {
    const scope = scopeOf({ messages_sent: count });
    const stopped = runFlow(flows[SEND], scope, { GENERATE_CODE: { code: '012345' }, SEND_EMAIL: { success: true } });
    if (!stopped || scope.sent.length) found.push(`a message is sent when the count is ${count}`);
  }
  for (const messages_sent of [undefined, '1']) {
    const scope = scopeOf({ messages_sent });
    for (let time = 0; time < 3; time++) runFlow(flows[SEND], scope, { GENERATE_CODE: { code: '012345' }, SEND_EMAIL: { success: true }, STORE_VARS: ['messages_sent'] });
    if (scope.sent.length) found.push('a message is sent that was not counted');
  }
  const fromBrowser = [SEND, CHECK].flatMap((id) => strings(flows[id]).filter((s) => /\bfields\b/.test(s)));
  const code = actionsOf(flows[CHECK], 'VERIFY_CODE').map((a) => a.params.code);
  if (fromBrowser.length !== 1 || fromBrowser[0] !== code[0]) found.push('a flow takes something else from the browser');
  if (/fields\.(code|(?!message_code|offer_message_code)\w+)/.test(code[0])) found.push('the check reads a field that is not the message code');
  return found;
}

describe('sign-in-form.json', () => {
  it('has only the form and its two flows, with nothing of an installation in it', () => {
    const file = load();
    assert.deepEqual(Object.keys(file), ['form', 'flows']);
    assert.deepEqual(Object.keys(file.flows), [SEND, CHECK]);
    for (const flow of Object.values<Json>(file.flows)) assert.deepEqual(Object.keys(flow), ['name', 'actions']);
    for (const key of Object.keys(file.form)) assert.ok(['name', 'languages', 'nodes', 'start', 'ending'].includes(key), key);
    const used = [...within(file.form)].filter((o) => 'flow_id' in o).map((o) => o.flow_id);
    assert.deepEqual([...new Set(used)].sort(), [SEND, CHECK]);
    assert.equal(used.length, text.split('#FLOW-').length - 1 - 2, 'every placeholder but the two keys is a flow_id');
    assert.equal(file.form.ending.resume_flow, true);
    assert.doesNotMatch(text, /connection_id|https?:|\bap_|\baf_|\bac_/);
  });

  it('uses each ID once, points only at nodes it has and leaves none out', () => {
    const file = load();
    const nodes = file.form.nodes.map((n: Json) => n.id);
    const ids = [...nodes, ...file.form.nodes.filter((n: Json) => n.type === 'STEP').flatMap(componentsOf).map((c: Json) => c.id)];
    assert.equal(new Set(ids).size, ids.length);
    for (const flow of Object.values(file.flows)) {
      const actions = [...within(flow)].filter((o) => o.action).map((o) => o.id);
      assert.equal(new Set(actions).size, actions.length);
    }
    const reached = new Set([...STARTS, undefined].flatMap((s) => walk(file, s).map((p) => p.node)));
    assert.deepEqual([...reached].sort(), [...nodes, ENDING].sort());
  });

  it('never leads back to an earlier node, which Auth0 refuses as an infinite loop', () => {
    const loops = (file: Json) => {
      const visit = (id: string, path: string[]): boolean => {
        if (path.includes(id)) return true;
        if (id === ENDING) return false;
        const { config } = nodeOf(file, id);
        const nexts = [config.next_node, config.fallback, ...(config.rules ?? []).map((r: Json) => r.next_node), ...ofType({ config }, 'JUMP_BUTTON').map((b) => b.config.next_node)];
        return nexts.filter(Boolean).some((next) => visit(next, [...path, id]));
      };
      return visit(file.form.start.next_node, []);
    };
    assert.equal(loops(load()), false);
    const looping = load();
    nodeOf(looping, 'step_code').config.next_node = 'router_start';
    assert.equal(loops(looping), true);
  });

  it('calls nothing but the code check, the message and the logic of a flow', () => {
    const { flows } = load();
    const used = (id: string) => [...new Set([...within(flows[id])].filter((o) => o.action).map((o) => `${o.type} ${o.action}`))].sort();
    const logic = ['FLOW BOOLEAN_CONDITION', 'FLOW ERROR_MESSAGE', 'FLOW STORE_VARS'];
    assert.deepEqual(used(SEND), ['AUTH0 SEND_EMAIL', ...logic, 'FLOW MAP_VALUE', 'OTP GENERATE_CODE'].sort());
    assert.deepEqual(used(CHECK), [...logic, 'OTP VERIFY_CODE'].sort());
  });

  it('is safe on every path', () => assert.deepEqual(problems(load()), []));

  it('starts where the Action says, and at the choice for a start it does not know', () => {
    const file = load();
    const first = (start?: string) => walk(file, start)[1].node;
    assert.deepEqual(STARTS.map(first), ['step_choice', 'flow_send', 'step_code', 'step_offer']);
    for (const start of UNKNOWN) assert.equal(first(start), 'step_choice');
  });

  it('sends at once only at start password', () => {
    const file = load();
    for (const start of STARTS) {
      const sends = walk(file, start).filter((p) => p.node !== ENDING && nodeOf(file, p.node).config.flow_id === SEND);
      const asked = sends.every((p) => p.path.some((id) => nodeOf(file, id).type === 'STEP'));
      assert.equal(sends.length > 0 && !asked, start === 'password', start);
      if (start === 'code') assert.equal(sends.length, 0);
    }
  });

  it('lets someone from offer go on from every screen, and never asks them for an invite', () => {
    const file = load();
    for (const { node } of walk(file, 'offer')) {
      assert.ok(!asksForCode(file, node));
      if (node === ENDING || nodeOf(file, node).type !== 'STEP') continue;
      assert.ok(ofType(nodeOf(file, node), 'JUMP_BUTTON').some((b) => b.config.next_node === ENDING), node);
    }
  });

  it('asks for the code at start code, and leaves it to the person after a message code', () => {
    const file = load();
    assert.deepEqual(walk(file, 'code').map((p) => p.node), ['router_start', 'step_code', ENDING]);
    const code = fieldsOf(nodeOf(file, 'step_code'));
    assert.deepEqual(code.map((f) => [f.id, f.required]), [['code', true]]);
    assert.equal(ofType(nodeOf(file, 'step_code'), 'JUMP_BUTTON').length, 0);
    for (const start of ['verify', 'password']) {
      const verified = walk(file, start).filter((p) => p.verified).map((p) => p.node);
      assert.deepEqual(verified.sort(), [ENDING, 'step_code', 'step_have_code']);
    }
    assert.deepEqual(ofType(nodeOf(file, 'step_have_code'), 'JUMP_BUTTON').map((b) => b.config.next_node), [ENDING]);
  });

  it('has the sign-out link, in the same tab, on every screen but the offer', () => {
    for (const node of load().form.nodes.filter((n: Json) => n.type === 'STEP')) {
      const html = ofType(node, 'RICH_TEXT').map((c) => c.config.content).join('');
      const links = html.match(/<a [^>]*>/g) ?? [];
      assert.deepEqual(links, node.id === 'step_offer' ? [] : ['<a href="{{vars.sign_out_address}}">'], node.id);
      if (links.length) assert.match(html, /go back to the app and sign in again/);
    }
  });

  it('offers 3 new messages a minute apart, and sends 4 at most whatever the browser asks', () => {
    const file = load();
    const buttons = [...within(file.form)].filter((o) => o.type === 'RESEND_BUTTON');
    assert.equal(buttons.length, 2);
    for (const { config } of buttons) assert.deepEqual([config.flow_id, config.max_attempts, config.waiting_time], [SEND, 3, 60]);
    const scope = scopeOf();
    const ends = Array.from({ length: 6 }, () => runFlow(file.flows[SEND], scope, { GENERATE_CODE: { code: '012345' }, SEND_EMAIL: { success: true } }));
    assert.deepEqual(ends.slice(0, 4), [undefined, undefined, undefined, undefined]);
    assert.match(ends[4]!, /last message.*sign in again/);
    assert.equal(ends[5], ends[4]);
    const written = actionsOf(file.flows[SEND], 'SEND_EMAIL').map(({ params }) => [params.to, params.subject, params.body]);
    assert.equal(written.length, 2, 'the first message, and a later one');
    assert.deepEqual(written[0], written[1]);
    const mails = scope.sent.filter((s: Json) => s.action === 'SEND_EMAIL').map((s: Json) => s.params);
    assert.equal(mails.length, 4);
    for (const mail of mails) {
      assert.equal(mail.to, 'person@example.test');
      assert.doesNotMatch(mail.body, /<a |https?:|\{\{vars/);
    }
    for (const { params } of scope.sent.filter((s: Json) => s.action === 'GENERATE_CODE')) assert.deepEqual(params, { reference: 'fake-reference', length: 6 });
  });

  it('opens both messages with the picture, escaped, only when there is one, and with no link', () => {
    const picture = `{% if custom_vars.logo_address contains 'https' %}<p><img src="{{custom_vars.logo_address | escape}}" width="64" alt=""></p>\n{% endif %}<p>Hello,</p>`;
    const messages = actionsOf(load().flows[SEND], 'SEND_EMAIL');
    assert.equal(messages.length, 2);
    for (const { params } of messages) {
      assert.ok(params.body.startsWith(picture), params.body);
      assert.equal(params.body.match(/<img /g).length, 1);
      assert.doesNotMatch(params.body, /<a[\s>]/);
      assert.equal(params.custom_vars.logo_address, '{{vars.logo_address}}');
    }
  });

  it('has no field or screen named logo_address', () => {
    const named = [...within(load().form)].filter((o) => [o.id, o.key, o.alias].includes('logo_address'));
    assert.deepEqual(named, []);
  });

  it('says when a message was not sent, on the screen the first time and as an error after that', () => {
    const flow = load().flows[SEND];
    const code = { code: '012345' };
    for (const answers of [
      { GENERATE_CODE: code, SEND_EMAIL: 'fails' }, { GENERATE_CODE: code, SEND_EMAIL: { success: false } }, { GENERATE_CODE: code, SEND_EMAIL: {} },
      { GENERATE_CODE: 'fails', SEND_EMAIL: { success: true } }, { GENERATE_CODE: {}, SEND_EMAIL: { success: true } },
    ]) {
      const scope = scopeOf();
      assert.equal(runFlow(flow, scope, answers), undefined);
      assert.match(scope.vars.message_text, /couldn't send/);
      assert.equal(scope.vars.verified_address, undefined);
      assert.match(runFlow(flow, scope, answers)!, /couldn't send/);
      if (answers.GENERATE_CODE !== code) assert.ok(!scope.sent.some((s: Json) => s.action === 'SEND_EMAIL'), 'a message with no code');
    }
  });

  it('sends nothing it could not count, and says so on the message screen', () => {
    const scope = scopeOf();
    const answers = { GENERATE_CODE: { code: '012345' }, SEND_EMAIL: { success: true } };
    assert.equal(runFlow(load().flows[SEND], scope, { ...answers, STORE_VARS: ['messages_sent'] }), undefined);
    assert.deepEqual(scope.sent, []);
    assert.match(scope.vars.message_text, /couldn't send/);
    assert.equal(runFlow(load().flows[SEND], scope, answers), undefined);
    assert.equal(scope.vars.messages_sent, '1');
    assert.match(scope.vars.message_text, /We sent/);
  });

  it('lets every step of the first message fail without an error, which no screen could show yet', () => {
    const first = [...within(load().flows[SEND])].find((o) => o.id === 'is_first_message')!.params.then;
    const steps = [...within(first)].filter((o) => o.action && o.action !== 'BOOLEAN_CONDITION');
    assert.ok(steps.length >= 4);
    for (const step of steps) {
      assert.notEqual(step.action, 'ERROR_MESSAGE');
      assert.equal(step.allow_failure, true, step.id);
    }
  });

  it('says on each screen what the contract asks for', () => {
    const file = load();
    const html = (id: string) => ofType(nodeOf(file, id), 'RICH_TEXT').map((c) => c.config.content).join('\n');
    const says = (id: string, ...patterns: RegExp[]) => patterns.forEach((p) => assert.match(html(id), p, id));
    says('step_choice', /\{\{vars\.provider_name\}\}/, /\{\{vars\.address\}\}/, /sign in again/);
    for (const id of ['step_message', 'step_message_offer']) {
      says(id, /\{\{vars\.message_text\}\}/, /\{\{vars\.address\}\}/, /few minutes/, /spam/i, /3 new messages/, /sign in again/);
    }
    says('step_code', /\{\{vars\.explanation\}\}/, /invite code/, /code made for that account/);
    says('step_have_code', /invite/i, /have an account here/, /without a code/, /[Ss]ign in there again/, /how your account signs in/, /[Aa]sk the person/);
    says('step_offer', /\{\{vars\.address\}\}/, /isn't confirmed/, /skip/);
    assert.doesNotMatch(html('step_offer'), /yours|your account|belongs|already|someone|somebody|taken|\bin use\b/i);
  });

  it('tells a wrong, a too old and a used-up code apart, with a way out that fits the messages left', () => {
    const flow = load().flows[CHECK];
    const said = (result: unknown, messages_sent: string) => runFlow(flow, scopeOf({ messages_sent }, { offer_message_code: '000000' }), { VERIFY_CODE: result })!;
    for (const [result, words] of [[{ valid: false, result: 'UNEQUAL' }, /isn't right/], [{ valid: false, result: 'EXPIRED' }, /is too old/], [{ valid: false, result: 'MISSING' }, /too many wrong tries/], ['fails', /too many wrong tries/]] as const) {
      assert.match(said(result, '1'), words);
      assert.match(said(result, '1'), /new message/);
      assert.match(said(result, '4'), words);
      assert.match(said(result, '4'), /can't send more|last message/);
      assert.match(said(result, '4'), /sign in again/);
    }
  });

  it('would catch a form that is broken on purpose', () => {
    const step = (file: Json, id: string) => nodeOf(file, id).config;
    const breaks: Record<string, (file: Json) => void> = {
      'verify goes past the message screen': (f) => (step(f, 'step_choice').next_node = 'step_code'),
      'a skip button on the required message screen': (f) => step(f, 'step_message').components.push({ id: 'skip', category: 'BLOCK', type: 'JUMP_BUTTON', config: { text: 'Skip', next_node: ENDING } }),
      'the message screen leads on without the check': (f) => (step(f, 'step_message').next_node = 'step_have_code'),
      'an unknown start gets the offer': (f) => (step(f, 'router_start').fallback = 'step_offer'),
      'the check node only sends': (f) => (step(f, 'flow_check').flow_id = SEND),
      'a hidden field named verified_address': (f) => (f.form.start.hidden_fields = [{ key: 'verified_address' }]),
      'a field named address': (f) => (step(f, 'step_code').components[1].id = 'address'),
      'a field named logo_address': (f) => (step(f, 'step_code').components[1].id = 'logo_address'),
      'a field that is not masked': (f) => (step(f, 'step_code').components[1].sensitive = false),
      'verified before the check': (f) => f.flows[CHECK].actions.unshift({ id: 'x', type: 'FLOW', action: 'STORE_VARS', params: { vars: { verified_address: '{{vars.address}}' } } }),
      'verified to what was typed': (f) => (actionsOf(f.flows[CHECK], 'STORE_VARS')[0].params.vars.verified_address = '{{fields.verified_address}}'),
      'verified whatever the answer': (f) => (f.flows[CHECK].actions[1].params.else = f.flows[CHECK].actions[1].params.then),
      'a misspelt var on a screen': (f) => (step(f, 'step_choice').components[0].config.content = 'From {{vars.provider_nam}}'),
      'a misspelt var in a flow': (f) => (actionsOf(f.flows[SEND], 'SEND_EMAIL')[0].params.to = '{{vars.adress}}'),
      'the address on the code screen, where start code has none': (f) => (step(f, 'step_code').components[0].config.content = '{{vars.address}}'),
      'a service name not escaped in the message': (f) => actionsOf(f.flows[SEND], 'SEND_EMAIL').forEach((a) => (a.params.body = a.params.body.replace(' | escape', ''))),
      'a counter that starts again on an unexpected value': (f) => (actionsOf(f.flows[SEND], 'MAP_VALUE')[0].params.fallback = '1'),
      'a first message sent without looking whether it was counted': (f) => {
        const first = [...within(f.flows[SEND])].find((o) => o.id === 'is_first_message')!.params;
        first.then = [first.then[0], ...first.then[1].params.then];
      },
      'checked against something typed': (f) => (f.flows[CHECK].actions[0].params.reference = '{{fields.message_code}}'),
    };
    for (const [name, change] of Object.entries(breaks)) {
      const file = load();
      change(file);
      assert.notDeepEqual(problems(file), [], name);
    }
  });
});
