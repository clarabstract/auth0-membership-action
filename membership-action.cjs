/**
 * Auth0 Action: asks the membership service who signed in and which
 * tenancy groups they are in, and puts that into the access tokens of every
 * service listed in the secret SERVICES. Install this whole file, unchanged,
 * as two Actions on the node22 runtime: one on post-login (v3), one on
 * credentials-exchange (v2). Auth0 calls only the handlers of the Action's
 * own trigger. README.md lists the secrets and what the installer must see to.
 *
 * It is CommonJS with no dependencies, because Auth0 runs it as it is.
 *
 * Nothing here may put a secret's value, or anything from the event, the form
 * or the membership service, into a denial's reason, an error or the log.
 */

const CHAT_ROLE = 'CHAT';
const SCRIPT_ROLE = 'SCRIPT';

// The most jwt-tenant-auth allows the claims to take together.
const MAX_CLAIMS_BYTES = 4096;

// 26 lowercase Crockford base32 characters, the first of them 0 to 7.
const WIRE_ID = /^[0-7][0-9a-hjkmnp-tv-z]{25}$/;

const GRAPHQL_NAME = /^[A-Za-z_][0-9A-Za-z_]*$/;

// Auth0's name for an authorization code sign-in. A refresh has another.
const CODE_SIGN_IN = 'oidc-basic-profile';

// Auth0's names for its own Google connection and for its email-and-password accounts.
const GOOGLE = 'google-oauth2';
const EMAIL_AND_PASSWORD = 'auth0';

// What people call the ways to sign in.
const PROVIDER_NAMES = new Map([
  [GOOGLE, 'Google'],
  [EMAIL_AND_PASSWORD, 'an email address and a password'],
  ['windowslive', 'Microsoft'],
  ['github', 'GitHub'],
]);

const MAX_CODE_LENGTH = 200;

// For all calls of one run together. Auth0 gives the whole trigger 20 seconds.
const CALLS_BUDGET_MS = 10_000;

// Auth0's limits on what api.cache keeps.
const MAX_CACHED_BYTES = 4096;
const MAX_CACHED_SECONDS = 24 * 60 * 60;
// How long before a token expires it is no longer used.
const TOKEN_MARGIN_SECONDS = 5 * 60;
// A refused token younger than this isn't replaced, because a new one would be
// refused as well, and the free plan has 1,000 a month.
const REPLACE_REFUSED_AFTER_MS = 10 * 60 * 1000;

// The JSON-RPC code of an error the service's schema declares.
const DECLARED_ERROR = -32009;

const REASONS = {
  identity: "This login can't be used here: Auth0 has linked it to another one, or didn't say which account it is.",
  notVerified: "This account's email address hasn't been verified yet. Use the link in the email you were sent, then sign in again.",
  noAddress: "This account has no email address, so it can't be used here. Please sign in another way.",
  addressNeeded:
    "This way of signing in didn't give us a verified email address, and a first sign-in needs one. " +
    'Verify your address with that account, then sign in again.',
  inviteNeeded: 'You need an invite to use this service. Ask the person who runs it for one, then sign in again.',
  code: "That didn't let you in. You need an invite to use this service: sign in again to try another code, or ask the person who runs it for one.",
  tryAgain: "We couldn't check your access just now. Please try again shortly.",
  size: `The membership claims are over ${MAX_CLAIMS_BYTES} bytes.`,
};

const CODE_EXPLANATION =
  "You're signed in, but this way of signing in can't use this service yet. " +
  'Type an invite from the person who runs the service, or a code that adds this way of signing in to an account you already have.';

const signInThatWay = (provider) =>
  `You already have an account here that signs in with ${PROVIDER_NAMES.get(provider) ?? 'another provider'}. Sign in that way instead.`;

const isSet = (value) => typeof value === 'string' && value !== '';
const isObject = (value) => typeof value === 'object' && value !== null;
const isWireId = (value) => isSet(value) && WIRE_ID.test(value);
const isRoleList = (value) =>
  Array.isArray(value) &&
  value.includes(CHAT_ROLE) &&
  value.every((name) => isSet(name) && GRAPHQL_NAME.test(name)) &&
  new Set(value).size === value.length;
const hasOnly = (object, names) => Object.keys(object).every((name) => names.includes(name));

/** The origin of a web address that has nothing after it but maybe a slash, or undefined. */
function originOf(value) {
  if (!isSet(value) || !URL.canParse(value)) return undefined;
  const { origin, protocol } = new URL(value);
  if (protocol !== 'https:') return undefined;
  return value === origin || value === `${origin}/` ? origin : undefined;
}

/** The entries of SERVICES, or undefined when it can't be read as a list. */
function listedServices(secrets) {
  try {
    const services = JSON.parse(secrets.SERVICES);
    return Array.isArray(services) ? services : undefined;
  } catch {
    // The error's text may hold part of the secret, so it goes no further.
    return undefined;
  }
}

const clientIdsOf = (entry) => [entry?.adminUiClientId, entry?.script?.clientId].filter((id) => id !== undefined);

/** What is wrong with one entry, as [name, whether it is good]. `services` is the whole list it is in. */
function serviceChecks(service, services, { MEMBERSHIP_AUDIENCE, MEMBERSHIP_CLIENT_ID }) {
  const { audience, adminUiClientId, roles, script } = service;
  const allClientIds = services.flatMap(clientIdsOf);
  const isOwnClientId = (id) =>
    isSet(id) && id !== MEMBERSHIP_CLIENT_ID && allClientIds.filter((other) => other === id).length === 1;
  const checks = [
    ['SERVICES', hasOnly(service, ['audience', 'adminUiClientId', 'roles', 'script'])],
    ['SERVICES audience', audience !== MEMBERSHIP_AUDIENCE && services.filter((s) => s?.audience === audience).length === 1],
  ];
  // These two go together: a service without an admin page has neither.
  if (adminUiClientId !== undefined || roles !== undefined) {
    checks.push(['SERVICES adminUiClientId', isOwnClientId(adminUiClientId)], ['SERVICES roles', isRoleList(roles)]);
  }
  if (script !== undefined) {
    const good =
      isObject(script) &&
      hasOnly(script, ['clientId', 'userId', 'tenancyGroupId']) &&
      isOwnClientId(script.clientId) &&
      isWireId(script.userId) &&
      isWireId(script.tenancyGroupId);
    checks.push(['SERVICES script', good]);
  }
  return checks;
}

/**
 * The entry of SERVICES for the service the token is for, or undefined when
 * this Action has nothing to do or has refused the request. Everything after
 * this goes by that entry alone, so no service's settings count for another.
 */
function serviceOf(event, sharedChecks, deny) {
  const secrets = event.secrets ?? {};
  const services = listedServices(secrets);
  if (services === undefined) {
    // Not refused, because that would block every login on the tenant. The
    // services refuse a token without the claims.
    console.log("Membership Action: SERVICES can't be read, so no token gets its claims.");
    return undefined;
  }
  const audience = event.resource_server?.identifier;
  const service = isSet(audience) ? services.find((s) => s?.audience === audience) : undefined;
  // Before the other secrets, so that a fault in them never touches other logins.
  if (service === undefined) return undefined;
  const checks = [
    ['CLAIM_NAMESPACE', isSet(secrets.CLAIM_NAMESPACE)],
    ['MEMBERSHIP_AUDIENCE', isSet(secrets.MEMBERSHIP_AUDIENCE)],
    ['MEMBERSHIP_CLIENT_ID', isSet(secrets.MEMBERSHIP_CLIENT_ID)],
    ...sharedChecks(secrets),
    ...serviceChecks(service, services, secrets),
  ];
  const atFault = checks.filter(([, ok]) => !ok).map(([name]) => name);
  if (atFault.length === 0) return service;
  deny(`The membership Action's secrets are missing or malformed: ${atFault.join(', ')}.`);
  return undefined;
}

/** What is wrong with the secrets only Post Login needs, as [name, whether it is good]. */
function postLoginSecrets(secrets) {
  const checks = [
    ['TOKEN_ISSUER', originOf(secrets.TOKEN_ISSUER) !== undefined && secrets.TOKEN_ISSUER.endsWith('/')],
    ['MEMBERSHIP_SERVICE_URL', originOf(secrets.MEMBERSHIP_SERVICE_URL) !== undefined],
    ['MEMBERSHIP_CLIENT_SECRET', isSet(secrets.MEMBERSHIP_CLIENT_SECRET)],
  ];
  if (isSet(secrets.CODE_FORM_ID)) checks.push(['CODE_FORM_ID', /^[\w-]+$/.test(secrets.CODE_FORM_ID)]);
  return checks;
}

const sizeOf = (claims) => Buffer.byteLength(JSON.stringify(claims), 'utf8');

function setClaims(api, claims, deny) {
  if (sizeOf(claims) > MAX_CLAIMS_BYTES) {
    deny(REASONS.size);
    return;
  }
  for (const [name, value] of Object.entries(claims)) api.accessToken.setCustomClaim(name, value);
}

/** A call that gave no usable answer. The message is logged, so it holds only fixed words and numbers. */
class CallFailed extends Error {}

/** Posts JSON and gives the status and the parsed body, undefined when that isn't JSON. */
async function postJson(step, url, body, headers, signal) {
  let status;
  let text;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      signal,
    });
    status = response.status;
    text = await response.text();
  } catch {
    // The error itself may hold the address or a header, so it goes no further.
    throw new CallFailed(`${step} ${signal.aborted ? 'timed out' : 'was not reached'}`);
  }
  try {
    return { status, answer: JSON.parse(text) };
  } catch {
    return { status, answer: undefined };
  }
}

/** The cache only saves tokens: when it fails, there is nothing in it. */
function ignoringFailure(useCache) {
  try {
    return useCache();
  } catch {
    return undefined;
  }
}

const cacheKey = (secrets) => `membership-token:${secrets.MEMBERSHIP_CLIENT_ID}`;

/** The cached token and when it was asked for, or undefined. */
function cachedServiceToken(secrets, cache) {
  const cached = ignoringFailure(() => cache.get(cacheKey(secrets))?.value);
  const [, askedAt, token] = /^(\d+) ([!-~]+)$/.exec(isSet(cached) ? cached : '') ?? [];
  return token === undefined ? undefined : { token, askedAt: Number(askedAt) };
}

async function newServiceToken(secrets, cache, signal) {
  const step = 'the token request';
  const { status, answer } = await postJson(
    step,
    `${secrets.TOKEN_ISSUER}oauth/token`,
    {
      grant_type: 'client_credentials',
      client_id: secrets.MEMBERSHIP_CLIENT_ID,
      client_secret: secrets.MEMBERSHIP_CLIENT_SECRET,
      audience: secrets.MEMBERSHIP_AUDIENCE,
    },
    {},
    signal,
  );
  if (status !== 200) throw new CallFailed(`${step} got HTTP ${status}`);
  const token = answer?.access_token;
  // Visible ASCII, as a header can hold it.
  if (!isSet(token) || !/^[!-~]+$/.test(token)) throw new CallFailed(`${step} got an odd answer`);

  // Not a number, and so not cached, when expires_in is missing.
  const seconds = Math.min(Number(answer.expires_in ?? NaN) - TOKEN_MARGIN_SECONDS, MAX_CACHED_SECONDS);
  const cached = `${Date.now()} ${token}`;
  if (seconds > 0 && cached.length <= MAX_CACHED_BYTES) {
    ignoringFailure(() => cache.set(cacheKey(secrets), cached, { ttl: Math.floor(seconds * 1000) }));
  }
  return token;
}

/**
 * Calls one of the membership service's two operations. Gives { signIn }, or
 * { refusal } for one of the errors expected, with the provider it may name.
 * Throws CallFailed for anything else.
 */
async function askMemberships({ method, params, refusals }, secrets, cache) {
  const signal = AbortSignal.timeout(CALLS_BUDGET_MS);
  const url = `${originOf(secrets.MEMBERSHIP_SERVICE_URL)}/jsonrpc`;
  const call = { jsonrpc: '2.0', id: 1, method, params };
  const callWith = (token) => postJson(method, url, call, { authorization: `Bearer ${token}` }, signal);
  const oddAnswer = () => new CallFailed(`${method} got an odd answer`);

  const cached = cachedServiceToken(secrets, cache);
  let reply = await callWith(cached?.token ?? (await newServiceToken(secrets, cache, signal)));
  if (reply.status === 401 && cached !== undefined && Date.now() - cached.askedAt >= REPLACE_REFUSED_AFTER_MS) {
    ignoringFailure(() => cache.delete(cacheKey(secrets)));
    reply = await callWith(await newServiceToken(secrets, cache, signal));
  }

  const { status, answer } = reply;
  if (status !== 200) throw new CallFailed(`${method} got HTTP ${status}`);
  if (answer?.jsonrpc !== '2.0' || answer.id !== call.id) throw oddAnswer();
  if (answer.error !== undefined) {
    const { code, data } = answer.error ?? {};
    if (code !== DECLARED_ERROR) throw Number.isInteger(code) ? new CallFailed(`${method} got JSON-RPC error ${code}`) : oddAnswer();
    const declared = Array.isArray(data?.errors) && data.errors.length === 1 ? data.errors[0] : undefined;
    const provider = declared?.existingAccountProvider ?? null;
    const type = declared?.__typename;
    if (!refusals.includes(type) || (provider !== null && !isSet(provider))) throw oddAnswer();
    return { refusal: { type, existingAccountProvider: provider } };
  }
  const signIn = answer.result?.signIn;
  if (!isGoodSignIn(signIn)) throw oddAnswer();
  return { signIn };
}

function isGoodSignIn(signIn) {
  if (!isObject(signIn) || !isWireId(signIn.userId)) return false;
  if (signIn.role !== 'ADMIN' && signIn.role !== 'MEMBER') return false;
  const { tenancyGroups, defaultTenancyGroupId } = signIn;
  if (!Array.isArray(tenancyGroups) || tenancyGroups.length === 0) return false;
  const good = tenancyGroups.every(
    (g) => isObject(g) && isWireId(g.tenancyGroupId) && typeof g.name === 'string',
  );
  if (!good) return false;
  const ids = new Set(tenancyGroups.map((g) => g.tenancyGroupId));
  return ids.size === tenancyGroups.length && ids.has(defaultTenancyGroupId);
}

/** What the membership service is told about a login with this one identity. */
function describeSignIn({ user, secrets }, service, identity) {
  const signIn = { audience: service.audience, issuer: secrets.TOKEN_ISSUER, subject: user.user_id };
  if (user.email_verified === true && isSet(user.email)) {
    signIn.verifiedEmail = user.email;
    // The only address that can let anyone in, so the only one that is Google's word.
    if (identity?.provider === GOOGLE) signIn.email = user.email;
  }
  return signIn;
}

/**
 * Whoever asks for a token names the client ID, so an admin's roles are only
 * safe while that app is set up as README.md says.
 */
function isAdminPageSignIn(event, { adminUiClientId: clientId }) {
  // Without isSet, an event with no client ID would match a service with no admin page.
  return isSet(clientId) && event.client?.client_id === clientId && event.transaction?.protocol === CODE_SIGN_IN;
}

/** Whether a person is there to fill in a form. */
function isInteractive(event, api) {
  // Auth0 gives false for a refresh and for prompt=none.
  return event.transaction?.protocol === CODE_SIGN_IN && api.redirect.canRedirect() === true;
}

function membershipClaims(event, service, { userId, role, tenancyGroups, defaultTenancyGroupId }) {
  const namespace = event.secrets.CLAIM_NAMESPACE;
  // SCRIPT is for programs, so no person gets it, not even an admin.
  const roles = role === 'ADMIN' && isAdminPageSignIn(event, service) ? service.roles.filter((r) => r !== SCRIPT_ROLE) : [CHAT_ROLE];
  const byGroup = (value) => Object.fromEntries(tenancyGroups.map((g) => [g.tenancyGroupId, value(g)]));
  const claims = {
    [`${namespace}user_id`]: userId,
    [`${namespace}tenants`]: byGroup(() => roles),
    [`${namespace}default_tenant`]: defaultTenancyGroupId,
  };
  const withNames = { ...claims, [`${namespace}tenant_names`]: byGroup((g) => g.name) };
  return sizeOf(withNames) <= MAX_CLAIMS_BYTES ? withNames : claims;
}

/**
 * What both Post Login handlers do.
 * - questionFor: takes the sign-in's description, gives the operation to
 *   call, its arguments and the declared errors it may answer with.
 *   Undefined refuses the login as a refused code does.
 * - onRefusal: ends the login when the answer is one of those errors, other
 *   than the one that asks for a verified address
 */
async function addTenancyGroups(event, api, deny, { questionFor, onRefusal }) {
  const service = serviceOf(event, postLoginSecrets, deny);
  if (service === undefined) return;

  const { user } = event;
  if (!isSet(user?.user_id) || !Array.isArray(user.identities) || user.identities.length !== 1) {
    deny(REASONS.identity);
    return;
  }
  const [identity] = user.identities;
  if (identity?.provider === EMAIL_AND_PASSWORD && !(isSet(user.email) && user.email_verified === true)) {
    deny(isSet(user.email) ? REASONS.notVerified : REASONS.noAddress);
    return;
  }
  const question = questionFor(describeSignIn(event, service, identity));
  if (question === undefined) {
    deny(REASONS.code);
    return;
  }

  const answer = await askMemberships(question, event.secrets, api.cache);
  // No code helps here, and the service says so before it looks at one.
  if (answer.refusal?.type === 'VerifiedAddressNeeded') deny(REASONS.addressNeeded);
  else if (answer.refusal !== undefined) onRefusal(answer.refusal);
  else setClaims(api, membershipClaims(event, service, answer.signIn), deny);
}

/**
 * Wraps a handler so that whatever goes wrong in it refuses the request,
 * because Auth0 doesn't document what it does when a handler throws.
 * `denyWith` is how the trigger refuses.
 */
const refusingFailures = (denyWith, handle) => async (event, api) => {
  const deny = (reason) => denyWith(api, reason);
  try {
    await handle(event, api, deny);
  } catch (error) {
    // Only a CallFailed has a message that is safe to log.
    console.log(`Membership Action: ${error instanceof CallFailed ? error.message : 'unexpected failure'}.`);
    deny(REASONS.tryAgain);
  }
};
const denyLogin = (api, reason) => api.access.deny(reason);
const denyTokenRequest = (api, reason) => api.access.deny('server_error', reason);

exports.onExecutePostLogin = refusingFailures(denyLogin, async (event, api, deny) => {
  await addTenancyGroups(event, api, deny, {
    questionFor: (signIn) => ({ method: 'resolveSignIn', params: signIn, refusals: ['VerifiedAddressNeeded', 'InviteNeeded'] }),
    onRefusal: ({ existingAccountProvider: provider }) => {
      const formId = event.secrets.CODE_FORM_ID;
      if (!isSet(formId) || !isInteractive(event, api)) {
        deny(provider === null ? REASONS.inviteNeeded : signInThatWay(provider));
        return;
      }
      const explanation =
        provider === null
          ? CODE_EXPLANATION
          : `${signInThatWay(provider)} An invite won't work for this sign-in, but a code made for that account will.`;
      api.prompt.render(formId, { vars: { explanation } });
    },
  });
});

// Auth0 runs this once the form is sent. The login was in the person's browser
// meanwhile, so nothing is taken over from before: every check runs again.
exports.onContinuePostLogin = refusingFailures(denyLogin, async (event, api, deny) => {
  await addTenancyGroups(event, api, deny, {
    questionFor: (signIn) => {
      const formId = event.secrets.CODE_FORM_ID;
      if (!isSet(formId) || event.prompt?.id !== formId) return undefined;
      const typed = event.prompt.fields?.code;
      const code = typeof typed === 'string' ? typed.trim() : '';
      if (code === '' || code.length > MAX_CODE_LENGTH) return undefined;
      return { method: 'useSignInCode', params: { ...signIn, code }, refusals: ['VerifiedAddressNeeded', 'InviteNeeded', 'CodeRefused'] };
    },
    // The form isn't shown again: Auth0 documents one form per Action, and
    // signing in again for each try slows down guessing. The reason is the
    // same whatever the service says, so it tells nothing about the code.
    onRefusal: () => deny(REASONS.code),
  });
});

exports.onExecuteCredentialsExchange = refusingFailures(denyTokenRequest, async (event, api, deny) => {
  const service = serviceOf(event, () => [], deny);
  if (service?.script === undefined) return;
  const { clientId, userId, tenancyGroupId } = service.script;
  if (event.client?.client_id !== clientId) return;
  const namespace = event.secrets.CLAIM_NAMESPACE;
  const claims = {
    [`${namespace}user_id`]: userId,
    [`${namespace}tenants`]: { [tenancyGroupId]: [SCRIPT_ROLE] },
    [`${namespace}default_tenant`]: tenancyGroupId,
  };
  setClaims(api, claims, deny);
});
