# auth0-membership-action

![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)

> **Status: contract approved, code out of date and not reviewed.** The owner
> approved the contract on 2026-12-27. The code, the tests and the rest of this
> page follow an older draft of it. Claude, an AI coding agent, wrote them all,
> and no human has reviewed the code. It has never run inside a real Auth0
> tenant. Details in [AI-DECLARATION.md](AI-DECLARATION.md).

Auth0 Action code, installed once per Auth0 tenant for all of our services.
Each time Auth0 issues a token for a service listed in its settings, at a
sign-in or a renewal, it asks our membership service who signed
in and which tenancy groups they are in, and writes that into the token.
Someone who can't use the service yet is asked for a code. Tokens for
anything else pass through unchanged.

Two files are installed:

- [membership-action.cjs](membership-action.cjs): the Action, CommonJS with no
  dependencies. The membership service itself keeps `auth0-membership-stub`.
- [code-form.json](code-form.json): the "Enter your code" form, for import.

The contract is [spec/cli.md](spec/cli.md).

## What it does

| Who | Gets |
| --- | --- |
| Someone the membership service lets into the service | their user ID, all their tenancy groups with names, their default one, and the role `CHAT` in each |
| An admin of the service, signing in by authorization code through the admin page's app | the same, with every role the service declares, `SCRIPT` included, in each group. A renewal, or any other app, gives `CHAT` |
| Someone without access, in a browser | the code form. A good code lets them in at once, a bad one ends the sign-in |
| Someone without access, at a renewal, a silent sign-in, or with no form set up | a refusal that says an invite is needed |
| Someone whose verified address belongs to an account that signs in another way | "You already have an account here that signs in with Google. Sign in that way instead.", above the code field when there is a form. Once a code is typed, every refused code gets one answer |
| An email-and-password account whose address isn't verified, or that has none | a refusal that says so, before the membership service is asked |
| Someone the membership service doesn't know, with no verified address | a refusal that asks them to verify it with that account and sign in again, never the code form |
| A login that Auth0 has linked to another one | a refusal |
| Anyone, while the membership service is down, slow (10 seconds for everything) or answers oddly, or when anything in the Action throws | a refusal that says to try again shortly |
| A service's script, by client credentials | its one fixed group with the role `SCRIPT`, without asking the membership service |
| One service's admin page app or script, with a token for another service | nothing extra: `CHAT` for the admin, and no claims for the script |

If the claims would be over 4096 bytes, the names are left out. If they are
still over, the sign-in is refused.

## Secrets

Set as Auth0 Action secrets. Only `MEMBERSHIP_CLIENT_SECRET` is truly secret;
give it to the Post Login Action alone. The rest is configuration. The
examples are made up.

| Secret | Needed by | What it is | Example |
| --- | --- | --- | --- |
| `CLAIM_NAMESPACE` | both | What the claim names start with | `https://claims.example.test/` |
| `SERVICES` | both | The services, as a JSON list | below |
| `TOKEN_ISSUER` | Post Login | The tenant's issuer, `https://`, ending in `/` | `https://fake-tenant.example.test/` |
| `MEMBERSHIP_SERVICE_URL` | Post Login | The membership service's address, `https://`, no path | `https://membership.example.test` |
| `MEMBERSHIP_AUDIENCE` | both | The membership service's API identifier | `https://membership.example.test/mcp` |
| `MEMBERSHIP_CLIENT_ID` | both | The machine-to-machine app this Action uses | `fake-membership-client` |
| `MEMBERSHIP_CLIENT_SECRET` | Post Login | **Secret.** That app's client secret | |
| `CODE_FORM_ID` | Post Login, optional | The form's ID. Without it nobody is asked for a code | `ap_fakeForm123` |

`SERVICES` has one entry per service. Only `audience` is required:

```json
[
  {
    "audience": "https://service.example.test/mcp",
    "adminUiClientId": "fake-admin-page-client",
    "roles": ["CHAT", "SCRIPT"],
    "script": {
      "clientId": "fake-script-client",
      "userId": "01jdq8m2k4t9v6x3c5b7n0p2r6",
      "tenancyGroupId": "01jdq8m2k4t9v6x3c5b7n0p2r5"
    }
  },
  { "audience": "https://no-admin-page.example.test/mcp" }
]
```

- `audience` is the service's API identifier in Auth0.
- `adminUiClientId` is the admin page's own app and `roles` is every role the
  service declares, `CHAT` among them. They go together. An admin gets
  exactly this list on the admin page, and everyone let in has `CHAT`, so a
  list without it is a fault.
- `script` is the service's script credential, and the user ID and tenancy
  group it gets, both in wire form.

Auth0 allows
[4096 characters a secret](https://auth0.com/docs/customize/actions/limitations).
With no spaces and a 55-character audience, 14 services with everything set
fit, or 27 with an admin page and no script.

What a mistake does:

| Mistake | Effect |
| --- | --- |
| A shared secret is missing or malformed | Every listed service's sign-ins are refused, and the reason names the secret |
| A fault in one entry | That service's sign-ins are refused, and the reason names the field. The other services work |
| An audience twice, a client ID used twice anywhere in the list, or `MEMBERSHIP_CLIENT_ID` in it | The same, for each service involved |
| `MEMBERSHIP_AUDIENCE` is listed | The membership service refuses everyone, this Action included, so every sign-in says to try again |
| `SERVICES` isn't a JSON list | Nothing is written or refused, because the Action can't tell which tokens are its own. Every service refuses its tokens, and each run logs one line |
| A service isn't listed, or its audience is misspelt | Its tokens are left unchanged, so it refuses them. Nothing is logged |

No reason or log line ever holds a secret's value.

## Install in Auth0

1. **The membership service first.** Install `auth0-membership-stub` for it,
   both Actions. Give its API a token lifetime of 24 hours (86400 seconds).
   Create a machine-to-machine app for this Action, authorized for that API
   alone with its write scope alone, and make it the script in the stub's
   Credentials Exchange Action. That is what lets this Action into the
   membership service.
2. **The form.** Actions > Forms > Create Form, then the link to import a JSON
   file, with `code-form.json`. Publish it. Its ID is in the address of the
   editor and on its Render tab. The file's `form` part is also a body for the
   Management API's create-form call.
3. **The two Actions, once for the tenant.** One with the trigger Login / Post
   Login (v3) bound into the Login flow, one with Credentials Exchange (v2)
   bound into Machine to Machine, both on Node 22. Paste
   `membership-action.cjs` into both, give each the secrets the table says it
   needs, deploy. They run beside
   the membership service's stub. If a listed service has a stub of its own,
   remove that one.
4. **Each further service** is one more entry in `SERVICES`, in both Actions.
   Check that the whole value is still a JSON list first: a typing mistake
   there stops every service.

What the installer has to see to, because the Action can't check it, is listed
in the contract under [Usage](spec/cli.md#usage). The ones that decide who gets
in or what they may do:

- Each admin page's app is used by that page and nothing else, with its exact
  callback addresses, no refresh token grant and no other origin allowed.
- Nothing else on the tenant writes claims in the namespace, and nothing links
  accounts inside Auth0.
- Only turn on the sign-in methods below.
- `TOKEN_ISSUER` stays the same. People are known by it and their Auth0 ID.

### Which sign-in methods may be turned on

The Action passes on an address as verified when Auth0 says so, and for an
outside provider Auth0
[repeats what the provider said](https://auth0.com/docs/manage-users/user-accounts/user-profiles/verified-email-usage).
The membership service then counts the address as that account's. A false one
lets nobody in as someone else, because only a Google address can use an
invite. But it tells which provider the real owner signs in with, or keeps
the address from them.

| Method | May be turned on |
| --- | --- |
| Google | yes |
| Auth0's own email-and-password accounts | yes, with Auth0's verification mail |
| GitHub, personal Microsoft accounts | after a test login shows that an address the provider hasn't confirmed comes out as not verified. Auth0 [says GitHub logins can be unverified](https://support.auth0.com/center/s/article/email-verified-False-when-user-logs-in-with-Github); we found nothing official for personal Microsoft accounts |
| Microsoft company directories (Azure AD, ADFS) | no. If one is ever needed, set its [Email Verification](https://auth0.com/docs/authenticate/identity-providers/enterprise-identity-providers/azuread-adfs-email-verification) to always false |
| Custom, SAML or OpenID Connect connections | no: whoever runs one can write any address |

### Signing in as someone else after a refusal

Auth0 keeps the browser signed in after an Action refuses a login. So "sign in
again" or "sign in that way instead" would go straight back in as the same
login. The app that started the sign-in has to handle the `access_denied`
error with a button that signs in with `prompt=login`, or logs out of Auth0
first. Auth0 [recommends the same](https://support.auth0.com/center/s/article/How-to-return-to-the-signup-screen-in-Forms).
The admin page can do that; a chat client that we don't control may not.

## Limits of the free plan

- **5 Actions and Forms together** ([pricing](https://auth0.com/pricing.md)).
  This takes 2 Actions and the form, and the membership service's stub takes 2
  more. That is all 5, however many services there are, so there is no room
  for any other Action or form.
- **1,000 machine-to-machine tokens a month**
  ([pricing](https://auth0.com/pricing.md)). The Action caches its token for
  as long as it lasts, but Auth0 says cached items are
  [not guaranteed](https://auth0.com/docs/customize/actions/limitations) to be
  there for the next login. In the worst case every sign-in and renewal takes
  one. Short access tokens mean many renewals, so watch the count in the first
  weeks. While the membership service refuses the Action's token, the Action
  keeps using it and asks for a new one every 10 minutes at most. So after
  fixing such a mistake in Auth0, sign-ins may take 10 minutes to work.
- **Mail for password accounts.** Auth0's
  [built-in email provider](https://auth0.com/docs/customize/email/smtp-email-providers)
  needs no setup but "does not support production use": 10 emails a minute
  whatever their kind, no templates of our own, always from
  `no-reply@auth0user.net`, and Auth0 may slow or block it after many bounces.
  That is enough to try password accounts out. Set up a mail provider before
  relying on them, because a password account gets in nowhere until its
  verification mail arrives, and a lost password needs a mail too. The pricing
  page lists "Email Workflow" as not available on the free plan and doesn't
  say what that covers, so check that a provider can be set up there.

## What Auth0's documentation settles

| Question | Answer |
| --- | --- |
| Do claims set after the form reach the token? | Auth0 [resumes the same Action](https://support.auth0.com/center/s/article/auth0-action-execution-order-when-rendering-forms) in `onContinuePostLogin`, and `setCustomClaim` applies to the token issued ["upon completion of the login flow"](https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger/post-login-api-object). [Auth0's own sample](https://developer.auth0.com/resources/labs/forms/personalize-and-protect-the-ux-with-auth0-forms) sets an ID token claim there. Nothing shows an access token claim, so it is on the list below |
| Can the form be shown again after a wrong code? | Not in a documented way: ["You can only render one form per Action"](https://auth0.com/docs/customize/forms/render). So a wrong code ends the sign-in |
| Is anything carried across the form? | No. Every check runs again on the event Auth0 gives the second handler. Only the code comes from the form, and only when `event.prompt.id` is our form |
| When can't a form be shown? | Redirects fail for a [refresh and for `prompt=none`](https://auth0.com/docs/customize/actions/redirect-with-actions). `canRedirect()` [is false for both](https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger/post-login-api-object), so the Action asks that, and takes only the protocol `oidc-basic-profile` |
| How long may it take? | [20 seconds](https://auth0.com/docs/customize/actions/limitations) for the whole trigger, all Actions in it together. This one stops at 10 |
| What may be cached? | [24 hours, 20 entries a trigger, 4 kB a value, 8 kB in all](https://auth0.com/docs/customize/actions/limitations) |
| Does a renewal run the Action? | [Yes](https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger), with the protocol [`oauth2-refresh-token`](https://auth0.com/docs/secure/tokens/refresh-tokens/use-refresh-tokens) |
| Is there a documented form file? | The file follows the [create-form schema](https://auth0.com/docs/api/management/v2/forms/create-form) and the wrapper of [Auth0's published templates](https://developer.auth0.com/resources/templates/email-otp-verification-with-auth0-email-provider.json), whose own page says to import it |

Also used: the [event object](https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger/post-login-event-object),
[form variables](https://auth0.com/docs/customize/forms/variables),
[credentials exchange](https://auth0.com/docs/customize/actions/explore-triggers/machine-to-machine-trigger/credentials-exchange-api-object)
and [client credentials](https://auth0.com/docs/get-started/authentication-and-authorization-flow/client-credentials-flow/call-your-api-using-the-client-credentials-flow).

**Guessing codes.** Each guess costs a whole sign-in through Auth0, and every
wrong code gets the same answer. Nothing counts them, here or in the
membership service. What protects a code is its 80 random bits.

## Check on the real tenant before relying on it

Only a real tenant can show these. Read tokens with the service's own token
check, on your own machine, and don't print or keep them.

- `event.resource_server.identifier` is there on a renewal, and names the API
  the new token is for. If it is absent, renewed tokens carry no groups and
  the service refuses them.
- An authorization code sign-in with PKCE reports `oidc-basic-profile`. If
  not, no form ever shows and admins get `CHAT`.
- `event.user.identities` and `event.client.client_id` are there on a login, a
  renewal and after the form.
- A password account's identity has the provider `auth0`, and Google's is
  `google-oauth2`.
- The form imports, shows the explanation as text, masks the code in Auth0's
  form logs, and gives it to the Action as `event.prompt.fields.code`.
- Claims set after the form are in the access token, and the first sign-in of
  someone with a code works to the end.
- `api.redirect.canRedirect()` is `true` for a normal sign-in, and a silent
  one is refused without a form.
- Cached tokens survive between logins, by comparing the tenant's
  machine-to-machine count with the number of sign-ins.
- What a refusal at a renewal does to the refresh token. If rotation has
  already used it up, a short outage signs people out rather than delaying
  them.
- The sentence of a refusal reaches the person in each client. Auth0 sends it
  back to the app as an error, and a chat client may show its own text.
- The membership service wakes from zero within the 10 seconds. If not, the
  first sign-in after a quiet spell says to try again, and the second works.
- The free plan takes the four Actions and the form.

## Why it doesn't offer to link accounts

Someone whose verified address already belongs to an account is told to sign
in the old way. A code made for the old account, typed into the form, adds the
new way. The Action doesn't offer to link the two there and then, because
Auth0's documentation rules it out inside a sign-in:

- Proving the old account takes a second `/authorize` while the first sign-in
  waits. Auth0 says that this
  [replaces the session, and `/continue` then fails](https://auth0.com/docs/manage-users/user-accounts/user-account-linking/link-user-accounts).
- One Action [can't both show a form and redirect](https://auth0.com/docs/customize/forms/render).

## When sign-ins fail

A refusal that says to try again also writes one line to the Action's log in
Auth0, such as `Membership Action: resolveSignIn got HTTP 403.` or `Membership
Action: the token request timed out.` So does a `SERVICES` that can't be read,
on every run. A line holds no code, address, ID, token or
credential.

## Tests

```
npm install
npm test
```

Most run the handlers with a fake `event` and `api` against a fake membership
service on a local HTTP server, then put the claims through `jwt-tenant-auth`'s
real token check. `jwt-tenant-auth` is a sibling dev dependency, copied in
without running its scripts (`.npmrc`), so it has to be built already. One test
waits out the 10 seconds.

`test/with-membership-service.test.ts` runs both Post Login handlers against
the real membership service on a real Postgres. It needs `membership-service`
installed beside this package, and is skipped without it. It runs a copy of
that package's last commit in `.data/`, and changes nothing there.
