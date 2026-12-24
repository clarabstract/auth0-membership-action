# auth0-membership-action

![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)

> **Status: vibecoded, not reviewed, contract not approved.** Written by
> Claude, an AI coding agent; no human has read the contract or the code. It
> has never run inside a real Auth0 tenant or against the real membership
> service. Details in [AI-DECLARATION.md](AI-DECLARATION.md).

Auth0 Action code for one service. Each time Auth0 issues a token for that
service, at a sign-in or a renewal, it asks our membership service who signed
in and which tenancy groups they are in, and writes that into the token.
Someone who can't use the service yet is asked for a code. Tokens for
anything else pass through unchanged.

Two files are installed:

- [membership-action.cjs](membership-action.cjs): the Action, CommonJS with no
  dependencies. It replaces `auth0-membership-stub`'s file.
- [code-form.json](code-form.json): the "Enter your code" form, for import.

The contract is [spec/cli.md](spec/cli.md).

## What it does

| Who | Gets |
| --- | --- |
| Someone the membership service lets into the service | their user ID, all their tenancy groups with names, their default one, and the role `CHAT` in each |
| An admin of the service, signing in by authorization code through the admin page's app | the same, with every role in `SERVICE_ROLES` in each group. A renewal gives `CHAT` |
| Someone without access, in a browser | the code form. A good code lets them in at once, a bad one ends the sign-in |
| Someone without access, at a renewal, a silent sign-in, or with no form set up | a refusal that says an invite is needed |
| Someone whose verified address belongs to an account that signs in another way | "You already have an account here that signs in with Google. Sign in that way instead.", above the code field when there is a form |
| An email-and-password account whose address isn't verified | a refusal that asks them to verify it, before the membership service is asked |
| A login that Auth0 has linked to another one | a refusal |
| Anyone, while the membership service is down, slow (10 seconds for everything) or answers oddly | a refusal that says to try again shortly |
| The service's script, by client credentials | its one fixed group with the role `SCRIPT`, without asking the membership service |

If the claims would be over 4096 bytes, the names are left out. If they are
still over, the sign-in is refused.

## Secrets

Set as Auth0 Action secrets. Both Actions may be given all of them. Only
`MEMBERSHIP_CLIENT_SECRET` is truly secret; the rest is configuration. The
examples are made up.

| Secret | Needed by | What it is | Example |
| --- | --- | --- | --- |
| `CLAIM_NAMESPACE` | both | What the claim names start with | `https://claims.example.test/` |
| `SERVICE_AUDIENCE` | both | The service's API identifier in Auth0 | `https://service.example.test/mcp` |
| `TOKEN_ISSUER` | Post Login | The tenant's issuer, `https://`, ending in `/` | `https://fake-tenant.example.test/` |
| `MEMBERSHIP_SERVICE_URL` | Post Login | The membership service's address, `https://`, no path | `https://membership.example.test` |
| `MEMBERSHIP_AUDIENCE` | Post Login | The membership service's API identifier | `https://membership.example.test/mcp` |
| `MEMBERSHIP_CLIENT_ID` | Post Login | The machine-to-machine app this Action uses | `fake-membership-client` |
| `MEMBERSHIP_CLIENT_SECRET` | Post Login | **Secret.** That app's client secret | |
| `CODE_FORM_ID` | Post Login, optional | The form's ID. Without it nobody is asked for a code | `ap_fakeForm123` |
| `ADMIN_UI_CLIENT_ID` | Post Login, with an admin page | The admin page's own app | `fake-admin-page-client` |
| `SERVICE_ROLES` | Post Login, with an admin page | Every role the service declares, one space between them | `CHAT SCRIPT` |
| `TENANCY_GROUP_ID` | Credentials Exchange | The script's fixed tenancy group, in wire form | `01jdq8m2k4t9v6x3c5b7n0p2r5` |
| `SCRIPT_CLIENT_ID` | Credentials Exchange | The script's client ID | `fake-script-client` |
| `SCRIPT_USER_ID` | Credentials Exchange | The script's internal user ID, in wire form | `01jdq8m2k4t9v6x3c5b7n0p2r6` |

A missing or malformed secret refuses every login to the service, and the
reason names the secret and never its value. The exception is
`SERVICE_AUDIENCE`: without it, or with a wrong one, tokens are left unchanged
and the service refuses them.

## Install in Auth0

1. **The membership service first.** Give its API a token lifetime of 24 hours
   (86400 seconds). Create a machine-to-machine app for this Action,
   authorized for that API alone with its write scope alone.
2. **Its Credentials Exchange Action.** Create an Action with the trigger
   Machine to Machine / Credentials Exchange (v2), Node 22, and paste
   `membership-action.cjs`. Its `SERVICE_AUDIENCE` is the membership service's
   audience and its `SCRIPT_CLIENT_ID` is the app from step 1. Without it, the
   membership service refuses this Action's own token.
3. **The form.** Actions > Forms > Create Form, then the link to import a JSON
   file, with `code-form.json`. Publish it. Its ID is in the address of the
   editor and on its Render tab. The file's `form` part is also a body for the
   Management API's create-form call.
4. **The service's two Actions.** One with the trigger Login / Post Login (v3)
   bound into the Login flow, one with Credentials Exchange (v2) bound into
   Machine to Machine. Paste the same file into both, add the secrets, deploy.
   Remove the stub's Actions.

What the installer has to see to, because the Action can't check it, is listed
in the contract under [Usage](spec/cli.md#usage). The ones that decide who gets
in or what they may do:

- The admin page's app is used by that page and nothing else, with its exact
  callback addresses, no refresh token grant and no other origin allowed.
- Nothing else on the tenant writes claims in the namespace, and nothing links
  accounts inside Auth0.
- Only turn on sign-in methods that prove who the person is.
- `TOKEN_ISSUER` stays the same. People are known by it and their Auth0 ID.

### Signing in as someone else after a refusal

Auth0 keeps the browser signed in after an Action refuses a login. So "sign in
again" or "sign in that way instead" would go straight back in as the same
login. The app that started the sign-in has to handle the `access_denied`
error with a button that signs in with `prompt=login`, or logs out of Auth0
first. Auth0 [recommends the same](https://support.auth0.com/center/s/article/How-to-return-to-the-signup-screen-in-Forms).
The admin page can do that; a chat client that we don't control may not.

## Limits of the free plan

- **5 Actions and Forms together** ([pricing](https://auth0.com/pricing.md)).
  One service takes two Actions, the form is shared, and the membership
  service takes one Action, or two when people sign in to it. That is 4 or 5.
  **A second product service doesn't fit** without paying, or without one
  Action that serves several services, which this isn't.
- **1,000 machine-to-machine tokens a month**
  ([pricing](https://auth0.com/pricing.md)). The Action caches its token for
  as long as it lasts, but Auth0 says cached items are
  [not guaranteed](https://auth0.com/docs/customize/actions/limitations) to be
  there for the next login. In the worst case every sign-in and renewal takes
  one. Short access tokens mean many renewals, so watch the count in the first
  weeks.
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
| When can't a form be shown? | Redirects fail for a [refresh and for `prompt=none`](https://auth0.com/docs/customize/actions/redirect-with-actions). The Action asks `canRedirect()`, and takes only the protocol `oidc-basic-profile` |
| How long may it take? | [20 seconds](https://auth0.com/docs/customize/actions/limitations) for the whole trigger, all Actions in it together. This one stops at 10 |
| What may be cached? | [24 hours, 20 entries a trigger, 4 kB a value, 8 kB in all](https://auth0.com/docs/customize/actions/limitations) |
| Does a renewal run the Action? | [Yes](https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger), with the protocol [`oauth2-refresh-token`](https://auth0.com/docs/secure/tokens/refresh-tokens/use-refresh-tokens) |
| Is there a documented form file? | The file follows the [create-form schema](https://auth0.com/docs/api/management/v2/forms/create-form) and the wrapper of [Auth0's published templates](https://developer.auth0.com/resources/templates/email-otp-verification-with-auth0-email-provider.json), whose own page says to import it |

Also used: the [event object](https://auth0.com/docs/customize/actions/explore-triggers/signup-and-login-triggers/login-trigger/post-login-event-object),
[form variables](https://auth0.com/docs/customize/forms/variables),
[credentials exchange](https://auth0.com/docs/customize/actions/explore-triggers/machine-to-machine-trigger/credentials-exchange-api-object)
and [client credentials](https://auth0.com/docs/get-started/authentication-and-authorization-flow/client-credentials-flow/call-your-api-using-the-client-credentials-flow).

**Guessing codes.** Each guess costs a whole sign-in through Auth0, and every
wrong code gets the same answer. The Action keeps no count, because it has
nowhere reliable to keep one. The real protection is the code itself, so the
membership service has to make codes long and random (80 bits or more), and
should count failures per sign-in.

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
- The free plan takes the Actions and the form.

## Not finished: linking a new way to sign in from the refusal

When someone's verified address already belongs to an account, the plan wants
to offer "add this way of signing in to it" there and then, by having them
sign in to the old account. **That isn't built, and the Action doesn't offer
it.** They are told to sign in the old way, and a code made for the old
account, typed into the form, adds the new way.

Auth0's documentation rules it out inside a sign-in:

- The old account would be proven with a second `/authorize` on the same Auth0
  domain while the first sign-in waits. Auth0 says that this
  [replaces the session, and `/continue` then fails](https://auth0.com/docs/manage-users/user-accounts/user-account-linking/link-user-accounts),
  and to link after the login completes instead.
- One Action [can't both show a form and redirect](https://auth0.com/docs/customize/forms/render),
  so the offer would take another Action, out of the free plan's five.
- It would need a page of our own that holds a signing secret, and an Auth0
  app for that page.

The design to build instead, on a page and not in this Action:

1. The person signs in the old way on a page of the membership service, with
   `prompt=login`, `max_age=0`, PKCE, and a fresh `state` and `nonce`. The page
   verifies the ID token and that `auth_time` is recent.
2. From there they choose "add a way to sign in". The page starts a second
   sign-in for the new way, with its own `state` and `nonce`, through an app
   that asks for no service's audience, so this Action leaves it alone.
3. The page shows both sign-ins and asks to confirm. Then its server calls
   `linkSignIn(audience, issuer, subject, verifiedEmail, existingSubject)`,
   with both subjects taken from ID tokens it verified itself.

To keep an attacker from finishing someone else's half-done link, or getting
someone to finish theirs, both sign-ins are tied to one browser by a
`Secure`, `HttpOnly`, `SameSite=Lax` cookie. The pending link is kept on the
server, works once and lapses after 10 minutes, and nothing is linked before
the confirmation. A `state` or `nonce` from another browser or another link is
refused. Auth0's guides to this are the
[server-side](https://auth0.com/docs/manage-users/user-accounts/user-account-linking/suggested-account-linking-server-side-implementation)
and [client-side](https://auth0.com/docs/manage-users/user-accounts/user-account-linking/user-initiated-account-linking-client-side-implementation)
ones, but both link inside Auth0, which we don't.

## When sign-ins fail

A refusal that says to try again also writes one line to the Action's log in
Auth0, such as `Membership Action: resolveSignIn got HTTP 403.` or `Membership
Action: the token request timed out.` It holds no code, address, ID, token or
credential.

## Tests

```
npm install
npm test
```

They run the handlers with a fake `event` and `api` against a fake membership
service on a local HTTP server, then put the claims through `jwt-tenant-auth`'s
real token check. `jwt-tenant-auth` is a sibling dev dependency, copied in
without running its scripts (`.npmrc`), so it has to be built already. One test
waits out the 10 seconds.
