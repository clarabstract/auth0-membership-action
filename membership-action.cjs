/**
 * Auth0 Action: asks the membership service who signed in, and puts that into
 * the access tokens of every service in its settings. It lets the owner into
 * the membership service itself without asking anything.
 *
 * Install it as one Action on post-login (v3), node22 runtime, with the two
 * strings of the settings block filled in and nothing else changed. README.md
 * says how. It is CommonJS with no dependencies, because Auth0 runs it as it is.
 * The contract is spec/cli.md.
 *
 * Nothing here may put the signing key, or anything from the event, the form,
 * the settings or the membership service, into a reason, an error or the log.
 * The only exceptions are the sign-out address and the name of the provider this
 * sign-in came through, which reasons may hold.
 */

// settings: start
const MEMBERSHIP_AUDIENCE = "";
const SETTINGS = "";
// settings: end

// Apps compare this text, so changing it breaks them.
const TRY_AGAIN = "Signing in isn't working right now. Try again in a few minutes.";

// What the tokens this Action signs give as their issuer. A name, never an address: nothing is fetched from it.
const OWN_ISSUER = 'https://auth0-membership-action.invalid/';
const OWN_TOKEN_SECONDS = 60;

// For all calls of one run together. Auth0 gives the whole trigger 20 seconds.
const CALLS_BUDGET_MS = 10_000;

// The most jwt-tenant-auth allows the claims to take together.
const MAX_CLAIMS_BYTES = 4096;
const MAX_CODE_LENGTH = 200;

const CHAT_ROLE = 'CHAT';

// The JSON-RPC code of an error the membership service's schema declares.
const DECLARED_ERROR = -32009;

// Auth0's names for a renewal and for a login in a browser by authorization code.
const RENEWAL = 'oauth2-refresh-token';
const CODE_SIGN_IN = 'oidc-basic-profile';

const GOOGLE = 'google-oauth2';
const EMAIL_AND_PASSWORD = 'auth0';
const PROVIDER_NAMES = {
  [GOOGLE]: 'Google',
  'oauth2|discord': 'Discord',
  [EMAIL_AND_PASSWORD]: 'an email address and a password',
};
const ANOTHER_PROVIDER = 'another provider';

// Hosts Auth0 keeps for itself: it drops claims named after them.
const AUTH0_HOSTS = /(^|\.)(auth0\.com|webtask\.io|webtask\.run)\.?$/;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isSet = (value) => typeof value === 'string' && value !== '';
const matches = (pattern) => (value) => typeof value === 'string' && pattern.test(value);
const lengthOf = (text) => [...text].length;

// ---------------------------------------------------------------- settings

// 26 lowercase Crockford base32 characters, the first of them 0 to 7.
const isWireId = matches(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/);
const isRoleName = matches(/^[A-Za-z][0-9A-Za-z_]{0,63}$/);
const isWebAddress = (value) => matches(/^https:\/\/\S+$/)(value) && URL.canParse(value);

function isOrigin(value) {
  if (!isWebAddress(value)) return false;
  const { origin } = new URL(value);
  return value === origin || value === `${origin}/`;
}

// Printable ASCII with nothing that could end the attribute or the template around it in the message.
const isLogoAddress = (value) =>
  isWebAddress(value) && value.length <= 500 && /^[!-~]+$/.test(value) && !/["'`<>\\{}]/.test(value);

function isClaimNamespace(value) {
  if (!isWebAddress(value)) return false;
  const { href, hostname } = new URL(value);
  return href === value && !/[?#]/.test(value) && value.endsWith('/') && !AUTH0_HOSTS.test(hostname);
}

const isRoleList = (value) =>
  Array.isArray(value) &&
  value.length <= 64 &&
  value.includes(CHAT_ROLE) &&
  value.every(isRoleName) &&
  new Set(value).size === value.length;

const isServiceName = (value) =>
  isSet(value) && lengthOf(value) <= 64 && value.trim() === value && !/[\p{Cc}\u2028\u2029]/u.test(value);

const isOwner = (value) =>
  isObject(value) &&
  matches(/^google-oauth2\|[^]/)(value.auth0UserId) &&
  isWireId(value.userId) &&
  isWireId(value.tenantId);

const isTokenIssuer = (value) => isOrigin(value) && value.endsWith('/');

const OWNER_FIELDS = {
  claimNamespace: isClaimNamespace,
  roles: isRoleList,
  adminPagesClientId: isSet,
  adminPageAddress: isWebAddress,
  owner: isOwner,
  tokenIssuer: isTokenIssuer,
};
const ASKING_FIELDS = {
  tokenIssuer: isTokenIssuer,
  address: isOrigin,
  signInFormId: matches(/^[\w-]+$/),
  sendsMessages: (value) => typeof value === 'boolean',
};
const SERVICE_FIELDS = {
  name: isServiceName,
  audience: matches(/^\S{1,500}$/u),
  claimNamespace: isClaimNamespace,
  roles: isRoleList,
  adminScope: matches(/^\S+$/),
  adminPagesClientId: isSet,
  adminPageAddress: (value) => value === undefined || isWebAddress(value),
  // The host is read from the parsed address too, because `127.0.0.1:` can also be a user name before an `@`.
  scriptsAddress: (value) => matches(/^http:\/\/127\.0\.0\.1:\S+$/)(value) && URL.canParse(value) && new URL(value).hostname === '127.0.0.1',
};

/** The names of the fields at fault, each after the name of the object it is in. */
const faultsIn = (object, objectName, fields) =>
  Object.entries(fields)
    .filter(([field, isGood]) => !isGood(object[field]))
    .map(([field]) => `${objectName} ${field}`);

/** SETTINGS as an object, or undefined when it isn't one. */
function parseSettings() {
  try {
    const settings = JSON.parse(SETTINGS);
    return isObject(settings) ? settings : undefined;
  } catch {
    return undefined;
  }
}

/** The key as the runtime holds it, from which it can't be read out again, or undefined when it isn't in its form. */
async function loadSigningKey(secret) {
  try {
    const { kty, crv, x, y, d } = JSON.parse(secret);
    if (kty !== 'EC' || crv !== 'P-256' || ![x, y, d].every(isSet)) return undefined;
    return await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  } catch {
    // The error's text may hold part of the key, so it goes no further.
    return undefined;
  }
}

// ---------------------------------------------------------------- log and reasons

const log = (what) => console.log(`Membership Action: ${what}.`);
const UNREADABLE = "SETTINGS can't be read";
const faultsText = (faults) => `settings missing or malformed: ${faults.join(', ')}`;

const signOutAddress = (tokenIssuer) => `${tokenIssuer}v2/logout`;

/** The Auth0 provider in a user ID, when it is one people have a name for. */
const providerOf = (userId) => Object.keys(PROVIDER_NAMES).find((provider) => userId.startsWith(`${provider}|`));
const nameOf = (provider) => (Object.hasOwn(PROVIDER_NAMES, provider ?? '') ? PROVIDER_NAMES[provider] : ANOTHER_PROVIDER);

/** `issuer` is undefined when the settings don't hold a good one. */
const notTheOwner = (issuer) =>
  'Only the owner can sign in here, with the Google account that was set up for it. ' +
  `To use another account, sign out first${issuer === undefined ? '' : ` at ${signOutAddress(issuer)}`}.`;

const REASONS = {
  settings: "Signing in to this service isn't set up right. Please tell the service's owner.",
  returnAddress: "This sign-in was started in a way that isn't allowed. Start it from the service's own page or program.",
  identity: "This login isn't set up in a way that can be used here. Signing in again won't help. Please tell the service's owner.",
  existingAccount:
    'An account here already has this email address. Sign in again in a browser to be told how that account signs in, ' +
    'or sign in again this way with a code made for that account.',
  code: "You need an invite to use this service, and that code didn't let you in. Sign in again to try another code.",
  size: "Your account is in too many tenancy groups to sign in here. Please tell the service's owner.",
};

const noAddress = (signOut) =>
  `This account doesn't give us an email address. Sign out at ${signOut} and sign in another way.`;

const inviteNeeded = (signOut) =>
  `You need an invite to use this service. If you have another account here, sign out at ${signOut} first, then sign in with that one.`;

function verifiedAddressNeeded(provider, sendsMessages, signOut) {
  if (provider !== EMAIL_AND_PASSWORD) {
    return (
      `You signed in with ${nameOf(provider)}, and it hasn't confirmed your email address. ` +
      `Verify the address there, then sign out at ${signOut} and sign in again.`
    );
  }
  return sendsMessages
    ? `Your email address isn't verified yet. Sign in again and type the code we send you. If the address is wrong, sign out at ${signOut} first and sign in another way.`
    : `This way of signing in can't be used yet. Sign out at ${signOut} and sign in another way.`;
}

const explanationOf = (existingAccountProvider) =>
  existingAccountProvider === null
    ? "You're signed in, but this way of signing in can't use this service yet."
    : `You already have an account here, and it signs in with ${nameOf(existingAccountProvider)}. ` +
      'Sign out with the link below, then sign in that way instead. Here, only a code made for that account works.';

// ---------------------------------------------------------------- calls

/** A call that gave no good answer. The message is logged, so it holds only fixed words and numbers. */
class CallFailed extends Error {}

const base64url = (bytes) => Buffer.from(bytes).toString('base64url');

/** A token for one call. It doesn't say who is signing in, and the membership service knows the key. */
async function signToken(key) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'ES256', typ: 'JWT' };
  const claims = { iss: OWN_ISSUER, aud: MEMBERSHIP_AUDIENCE, iat: now, exp: now + OWN_TOKEN_SECONDS };
  const content = [header, claims].map((part) => base64url(JSON.stringify(part))).join('.');
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(content));
  return `${content}.${base64url(signature)}`;
}

/** The one error the schema declares that this answer holds, or undefined. */
function declaredError(error) {
  const errors = error?.data?.errors;
  return error?.code === DECLARED_ERROR && Array.isArray(errors) && errors.length === 1 && isObject(errors[0]) ? errors[0] : undefined;
}

/**
 * What one run asks the membership service, within one time limit. `ask` gives
 * { result }, or { refusal } for a declared error named in `expected`, and
 * throws CallFailed for anything else.
 */
function membershipService(address, key) {
  const url = `${new URL(address).origin}/jsonrpc`;
  let signal;
  let calls = 0;

  return async function ask(method, params, expected) {
    signal ??= AbortSignal.timeout(CALLS_BUDGET_MS);
    const id = ++calls;
    const token = await signToken(key);
    let status;
    let text;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        redirect: 'error',
        signal,
      });
      status = response.status;
      text = await response.text();
    } catch {
      // The error may hold the address, so it goes no further.
      throw new CallFailed(`${method} ${signal.aborted ? 'timed out' : "wasn't reached"}`);
    }
    if (status !== 200) throw new CallFailed(`${method} got HTTP ${status}`);

    const answer = parsed(text);
    const isError = isObject(answer) && Object.hasOwn(answer, 'error');
    if (isObject(answer) && answer.id === id && isError !== Object.hasOwn(answer, 'result')) {
      if (!isError) return { result: answer.result };
      const refusal = declaredError(answer.error);
      if (expected.includes(refusal?.__typename)) return { refusal };
      const code = answer.error?.code;
      if (Number.isInteger(code) && code !== DECLARED_ERROR) throw new CallFailed(`${method} got JSON-RPC error ${code}`);
    }
    throw new CallFailed(`${method} got an odd answer`);
  };
}

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Asks `resolveSignIn` or `useSignInCode`. Gives { signIn, addressUnverified }
 * or { refused, existingAccountProvider }, `refused` being the error's name.
 */
async function askAboutSignIn(ask, method, params, expected) {
  const { result, refusal } = await ask(method, params, expected);
  if (refusal !== undefined) {
    const { __typename: refused, existingAccountProvider = null } = refusal;
    if (existingAccountProvider !== null && !isSet(existingAccountProvider)) throw new CallFailed(`${method} got an odd answer`);
    return { refused, existingAccountProvider };
  }
  if (!isObject(result) || typeof result.addressUnverified !== 'boolean' || !isGoodSignIn(result.signIn)) {
    throw new CallFailed(`${method} got an odd answer`);
  }
  return { signIn: result.signIn, addressUnverified: result.addressUnverified };
}

function isGoodSignIn(signIn) {
  if (!isObject(signIn) || !isWireId(signIn.userId) || !['ADMIN', 'MEMBER'].includes(signIn.role)) return false;
  const { tenancyGroups, defaultTenantId } = signIn;
  if (!Array.isArray(tenancyGroups) || tenancyGroups.length === 0) return false;
  if (!tenancyGroups.every((group) => isObject(group) && isWireId(group.tenantId) && typeof group.name === 'string')) return false;
  const ids = new Set(tenancyGroups.map((group) => group.tenantId));
  return ids.size === tenancyGroups.length && ids.has(defaultTenantId);
}

// ---------------------------------------------------------------- rules both ways share

const isRenewal = (event) => event.transaction?.protocol === RENEWAL;

/** Whether a login through the admin pages' app goes back to this very page, in the open. */
function returnsTo(event, adminPageAddress) {
  const { protocol, redirect_uri: returnAddress, response_mode: responseMode } = event.transaction ?? {};
  return protocol === CODE_SIGN_IN && isSet(returnAddress) && returnAddress === adminPageAddress && responseMode !== 'web_message';
}

const hasOneIdentity = (user) => Array.isArray(user?.identities) && user.identities.length === 1;

const sizeOf = (claims) => Buffer.byteLength(JSON.stringify(claims), 'utf8');

function setClaims(api, claims) {
  for (const [name, value] of Object.entries(claims)) api.accessToken.setCustomClaim(name, value);
}

// ---------------------------------------------------------------- the membership service: only the owner

/**
 * Lets the owner in, by the settings and Auth0's event alone, so that they get in while
 * the membership service can't answer. Gives the reason to refuse, or undefined.
 */
function letOwnerIn(event, api, isAfterForm) {
  let issuer;
  try {
    const settings = parseSettings();
    const own = isObject(settings?.membershipService) ? settings.membershipService : {};
    if (isTokenIssuer(own.tokenIssuer)) issuer = own.tokenIssuer;
    const faults = settings === undefined ? [] : faultsIn(own, 'membershipService', OWNER_FIELDS);
    // The owner's way in doesn't use `services`, but a list that isn't there is still worth the line.
    const problems = [
      ...(Array.isArray(settings?.services) ? [] : [UNREADABLE]),
      ...(faults.length > 0 ? [faultsText(faults)] : []),
    ];
    if (problems.length > 0) log(problems.join('; '));
    if (settings === undefined || faults.length > 0) return notTheOwner(issuer);

    const { claimNamespace, roles, owner } = own;
    const isOwnerHere =
      !isAfterForm &&
      event.user?.user_id === owner.auth0UserId &&
      event.connection?.name === GOOGLE &&
      hasOneIdentity(event.user) &&
      event.client?.client_id === own.adminPagesClientId &&
      (isRenewal(event) || returnsTo(event, own.adminPageAddress));
    if (!isOwnerHere) return notTheOwner(issuer);

    setClaims(api, {
      [`${claimNamespace}user_id`]: owner.userId,
      [`${claimNamespace}tenants`]: { [owner.tenantId]: roles },
      [`${claimNamespace}default_tenant`]: owner.tenantId,
    });
    return undefined;
  } catch {
    return notTheOwner(issuer);
  }
}

// ---------------------------------------------------------------- any other service

/** The return rule and the admin scope rule. A renewal has neither: it has no return address. */
function isStartedAsAllowed(event, service) {
  if (isRenewal(event)) return true;
  if (event.client?.client_id === service.adminPagesClientId && !returnsTo(event, service.adminPageAddress)) return false;

  const { protocol, redirect_uri: returnAddress, requested_scopes: requested, target_scopes: target } = event.transaction ?? {};
  const lists = [requested, target].filter(Array.isArray);
  if (lists.length === 0) return false;
  const scopes = lists.flat().filter(isSet);
  // Auth0 gives a password sign-in that asks for no scope every scope there is.
  if (protocol !== CODE_SIGN_IN && scopes.length === 0) return false;
  if (!scopes.includes(service.adminScope)) return true;
  return (
    protocol === CODE_SIGN_IN &&
    isSet(returnAddress) &&
    (returnAddress === service.adminPageAddress || returnAddress === service.scriptsAddress)
  );
}

/** The claims for this person, or undefined when they are too long. */
function membershipClaims({ claimNamespace, roles: declared }, { userId, role, otherRoles, tenancyGroups, defaultTenantId }) {
  const others = Array.isArray(otherRoles) ? otherRoles : [];
  const roles = role === 'ADMIN' ? declared : declared.filter((name) => name === CHAT_ROLE || others.includes(name));
  const byGroup = (value) => Object.fromEntries(tenancyGroups.map((group) => [group.tenantId, value(group)]));
  const claims = {
    [`${claimNamespace}user_id`]: userId,
    [`${claimNamespace}tenants`]: byGroup(() => roles),
    [`${claimNamespace}default_tenant`]: defaultTenantId,
  };
  const withNames = { ...claims, [`${claimNamespace}tenant_names`]: byGroup((group) => group.name) };
  return [withNames, claims].find((some) => sizeOf(some) <= MAX_CLAIMS_BYTES);
}

/** What the form left, when it is ours. What the browser typed is in `fields`, and never counts as verifying. */
function readForm(event, { signInFormId, sendsMessages }) {
  const prompt = event.prompt?.id === signInFormId ? event.prompt : undefined;
  const { start, verified_address: verifiedAddress } = prompt?.vars ?? {};
  const typed = prompt?.fields?.code;
  return {
    mayGoOnUnverified: start === 'code' || start === 'offer',
    verified: sendsMessages && isSet(verifiedAddress) && verifiedAddress === event.user.email,
    code: typeof typed === 'string' ? typed.trim() : '',
  };
}

/** Where the form starts for this answer, or undefined when it has nothing to ask. */
function formStart({ refused, addressUnverified }, { address, provider, sendsMessages }) {
  if (refused === 'InviteNeeded') return 'code';
  if (!sendsMessages || address === undefined) return undefined;
  if (refused === 'VerifiedAddressNeeded') return provider === EMAIL_AND_PASSWORD ? 'password' : 'verify';
  return addressUnverified ? 'offer' : undefined;
}

/** Why someone the membership service doesn't let in is refused, when there is no form to show. */
function refusalReason(refused, { existingAccountProvider, codeTooLong, address, provider, sendsMessages, signOut }) {
  if (refused === 'VerifiedAddressNeeded') {
    return address === undefined ? noAddress(signOut) : verifiedAddressNeeded(provider, sendsMessages, signOut);
  }
  // Before the code, and the same whether one was typed or not, so that it tells nothing about the code.
  if (existingAccountProvider !== null) return REASONS.existingAccount;
  return refused === 'CodeRefused' || codeTooLong ? REASONS.code : inviteNeeded(signOut);
}

/**
 * Everything for a token to a service in the settings. Gives the reason to
 * refuse the sign-in, or undefined when it goes on or the form was shown.
 */
async function askMembershipService(event, api, isAfterForm) {
  const settings = parseSettings();
  if (!Array.isArray(settings?.services)) {
    // Not refused, because that would block every login on the tenant. The services refuse a token without the claims.
    log(UNREADABLE);
    return undefined;
  }
  const audience = event.resource_server?.identifier;
  const entries = isSet(audience) ? settings.services.filter((entry) => isObject(entry) && entry.audience === audience) : [];
  if (entries.length === 0) return undefined;
  // Everything from here on goes by this entry alone, so no service's settings count for another.
  const [service] = entries;

  const membership = isObject(settings.membershipService) ? settings.membershipService : {};
  const key = await loadSigningKey(event.secrets?.MEMBERSHIP_SIGNING_KEY);
  const faults = [
    ...(isSet(MEMBERSHIP_AUDIENCE) ? [] : ['MEMBERSHIP_AUDIENCE']),
    ...(key === undefined ? ['MEMBERSHIP_SIGNING_KEY'] : []),
    ...faultsIn(membership, 'membershipService', ASKING_FIELDS),
    ...faultsIn(service, 'services', SERVICE_FIELDS),
    ...(entries.length > 1 ? ['services audience, listed twice'] : []),
  ];
  if (faults.length > 0) {
    log(faultsText(faults));
    return REASONS.settings;
  }

  if (!isStartedAsAllowed(event, service)) return REASONS.returnAddress;
  const { user } = event;
  if (!isSet(user?.user_id) || !hasOneIdentity(user)) return REASONS.identity;

  const { tokenIssuer, sendsMessages, signInFormId, logoAddress } = membership;
  const signOut = signOutAddress(tokenIssuer);
  const provider = providerOf(user.user_id);
  const address = isSet(user.email) ? user.email : undefined;
  const signIn = {
    audience,
    issuer: tokenIssuer,
    subject: user.user_id,
    ...(address === undefined ? {} : { address }),
    // Whoever signs up with a password can give any address, so for those only our own message counts.
    providerVouches: address !== undefined && user.email_verified === true && provider !== EMAIL_AND_PASSWORD,
  };
  const ask = membershipService(membership.address, key);
  const resolve = () => askAboutSignIn(ask, 'resolveSignIn', signIn, ['VerifiedAddressNeeded', 'InviteNeeded']);

  let answer;
  let existingAccountProvider;
  let codeTooLong = false;
  if (isAfterForm) {
    // The login was in the person's browser meanwhile, so every check above ran again.
    const form = readForm(event, membership);
    // Even someone who would get in by now: another person may have taken the password over while the form was open.
    if (!form.verified && !form.mayGoOnUnverified) return verifiedAddressNeeded(provider, sendsMessages, signOut);
    if (form.verified) {
      await ask('recordVerifiedAddress', { issuer: tokenIssuer, subject: user.user_id, address }, ['AddressAlreadyVerified']);
    }
    answer = await resolve();
    existingAccountProvider = answer.existingAccountProvider;
    if (answer.refused === 'InviteNeeded' && form.code !== '') {
      if (lengthOf(form.code) > MAX_CODE_LENGTH) codeTooLong = true;
      else answer = await askAboutSignIn(ask, 'useSignInCode', { ...signIn, code: form.code }, ['VerifiedAddressNeeded', 'CodeRefused']);
    }
  } else {
    answer = await resolve();
    existingAccountProvider = answer.existingAccountProvider;
    if (!isRenewal(event)) await makeServiceKnown(ask, service);

    const start = formStart(answer, { address, provider, sendsMessages });
    if (start !== undefined && event.transaction?.protocol === CODE_SIGN_IN && api.redirect.canRedirect() === true) {
      // Only for the message, so it is in none of the field lists above: a bad one stops nobody.
      const hasLogo = isLogoAddress(logoAddress);
      const vars = {
        start,
        service_name: service.name,
        provider_name: nameOf(provider),
        sign_out_address: signOut,
        message_reference: crypto.randomUUID(),
        ...(start === 'code' ? { explanation: explanationOf(existingAccountProvider) } : { address }),
        ...(hasLogo ? { logo_address: logoAddress } : {}),
      };
      api.prompt.render(signInFormId, { vars });
      if (sendsMessages && logoAddress !== undefined && !hasLogo) log('settings not in their form: membershipService logoAddress');
      return undefined;
    }
  }

  if (answer.refused !== undefined) {
    return refusalReason(answer.refused, { existingAccountProvider, codeTooLong, address, provider, sendsMessages, signOut });
  }
  const claims = membershipClaims(service, answer.signIn);
  if (claims === undefined) return REASONS.size;
  setClaims(api, claims);
  return undefined;
}

/** Tells the membership service about this service, so that the owner can let people in. A failure changes nothing for the login. */
async function makeServiceKnown(ask, { audience, name, roles }) {
  try {
    await ask('makeServiceKnown', { audience, name, roles }, ['ServiceAlreadyKnown']);
  } catch (error) {
    logFailure(error);
  }
}

// Only a CallFailed has a message that is safe to log.
const logFailure = (error) => log(error instanceof CallFailed ? error.message : 'something unexpected failed');

// ---------------------------------------------------------------- handlers

/**
 * Whatever goes wrong refuses the sign-in. The refusal itself is outside the
 * `try`, so that Auth0 gets the error when that is what throws.
 */
const handler = (isAfterForm) => async (event, api) => {
  let reason;
  try {
    const isForMembershipService = isSet(MEMBERSHIP_AUDIENCE) && event.resource_server?.identifier === MEMBERSHIP_AUDIENCE;
    reason = isForMembershipService ? letOwnerIn(event, api, isAfterForm) : await askMembershipService(event, api, isAfterForm);
  } catch (error) {
    logFailure(error);
    reason = TRY_AGAIN;
  }
  if (reason !== undefined) api.access.deny(reason);
};

exports.onExecutePostLogin = handler(false);
exports.onContinuePostLogin = handler(true);
