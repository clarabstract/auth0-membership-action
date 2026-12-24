<!-- format: https://github.com/clarabstract/spec-component/blob/v0.3/references/script.md -->
# auth0-membership-action

An Auth0 Action that asks the membership service who signed in and
which tenancy groups they are in, and puts that into the access tokens
of every service listed in its settings. It is installed once per
Auth0 tenant. Tokens for anything not listed pass through it
unchanged.

## Usage

It is not run from a command line. Auth0 runs it while it issues a
token. It is installed as two Actions on the `node22` runtime, both
holding the same file, unchanged and with no dependencies:

    trigger post-login, v3             bound into the Login flow
    trigger credentials-exchange, v2   bound into Machine to Machine

Auth0 runs Post Login for a login and again each time a refresh token
is exchanged, so a change in the membership service reaches a token at
its next renewal. When the first handler shows the code form, Auth0
pauses the login and runs the same Action's continue handler once the
form is sent.

The membership service itself is not one of the services listed. Its
own tokens come from auth0-membership-stub, whose Credentials Exchange
half gives this Action's client, `MEMBERSHIP_CLIENT_ID`, the role
`SCRIPT` there. Without it the membership service refuses this Action.
The stub and this Action are bound side by side, and each leaves the
other's tokens alone.

Whoever installs it sees to these things the Action can't check:

- Each service's own schema declares the roles `CHAT` and `SCRIPT`,
  and its `roles` in `SERVICES` names every role it declares.
- `CLAIM_NAMESPACE` is the very string every listed service's token
  check has as its `namespace`, and a service's `audience` in
  `SERVICES` is the one its token check has. With another audience its
  tokens are left unchanged, and nothing is refused to show it.
- `TOKEN_ISSUER` is the `iss` of the tokens the tenant issues, and
  the issuer the membership service knows people by. When people sign
  in through a custom domain, it is that domain. Changing it later
  makes everyone a stranger.
- The app an `adminUiClientId` names is used by that service's admin
  page and nothing else. Its callback addresses are that page's own,
  written out in full. Its allowed web origins and CORS origins are
  empty or that page's origin. Its only grant is authorization code
  with PKCE, with no refresh token grant. A client ID is public, so a
  looser app would let a sign-in elsewhere get an admin's roles.
- The client `MEMBERSHIP_CLIENT_ID` names is authorized for the
  membership service's API alone, with its write scope alone, and is
  not any service's own script credential.
- Nothing else that runs while Auth0 issues a token writes a claim
  whose name starts with `CLAIM_NAMESPACE`.
- No app has a multi-resource refresh token policy, and nothing on
  the tenant links accounts automatically.
- The only ways to sign in that are turned on are ones whose word on
  an address can be taken. The Action sends `verifiedEmail` whenever
  Auth0 says the address is verified, and for any outside provider
  Auth0 only repeats what that provider said. The membership service
  then takes the address as that account's own. A false one lets
  nobody in as someone else, but it tells which provider the real
  owner signs in with, or keeps the address from them. These may be
  turned on: Google, and Auth0's own email-and-password accounts, with
  Auth0's verification mail. GitHub and personal Microsoft accounts
  may be once a test login shows that an address the provider hasn't
  confirmed comes out as not verified. These may not: a company
  directory or any connection set to always call addresses verified,
  and a custom, SAML or OpenID Connect connection whose operator can
  write any address.

## Arguments and options

The files that are installed, and the functions the Action exports.
Auth0 calls only those of the Action's own trigger.

| Name | Required | Default | Meaning | Serves |
| --- | --- | --- | --- | --- |
| `membership-action.cjs` | yes | none | The whole of the installed code, at the package root. CommonJS JavaScript with no `require` or `import`, under Auth0's limit of 100 kB. It holds no ID, address or secret value. Its only exports are the three handlers | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `code-form.json` | no | none | The code form, at the package root, in the format Auth0's dashboard imports: `{ version, form, flows, connections }`. Its `form` is also a body for the Management API's create-form call. One step, with one required text field whose ID is `code`, at most 200 characters, marked sensitive so that Auth0 masks it. It asks for "your code", which may be an invite or one that adds this way to sign in to an account the person has. Above the field it shows the Action's explanation, `vars.explanation`. Its wording may change | @spec(framework-runtime:requirements.memberships.invited-people-only) @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `onExecutePostLogin(event, api)` | yes | none | The `post-login` handler, for a login or a refresh. Calls `resolveSignIn` and ends as Exit codes says | @spec(framework-runtime:requirements.memberships.current-groups-in-token) @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `onContinuePostLogin(event, api)` | yes | none | The `post-login` handler for a login the code form paused. It relies on nothing the first handler found: it repeats every check on the event, then calls `useSignInCode` in place of `resolveSignIn`. It never shows a form | @spec(framework-runtime:requirements.memberships.invited-people-only) @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `onExecuteCredentialsExchange(event, api)` | yes | none | The `credentials-exchange` handler. It knows one credential, the service's script's, and gives it one fixed tenancy group with the role `SCRIPT`. It calls nothing | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |

## Environment

Auth0 Action secrets, read as `event.secrets.<NAME>`. A secret is set
when it is a non-empty string. Values are used as given: nothing is
trimmed or changed in case. "Both" means both triggers. Only
`MEMBERSHIP_CLIENT_SECRET` is truly secret, and it is given to the
Post Login Action alone. Credentials Exchange never reads a secret
that isn't marked "Both".

An ID in wire form is a `WireId` of jwt-tenant-auth's contract. A web
address here starts with `https://`.

| Variable | Required | Meaning | Serves |
| --- | --- | --- | --- |
| `CLAIM_NAMESPACE` | yes | Both. What the claim names start with, as jwt-tenant-auth's `Auth0ClaimsMapping` has it. Only checked to be set | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `SERVICES` | yes | Both. The services that use this Action, as a JSON list in the form given below | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `TOKEN_ISSUER` | yes | Post Login. The tenant's issuer: a web address with no path, ending in `/`. Sent as `issuer`, and `<TOKEN_ISSUER>oauth/token` is where the Action gets its own token | @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `MEMBERSHIP_SERVICE_URL` | yes | Post Login. The membership service's address: a web address with no path, with or without the `/` at the end | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `MEMBERSHIP_AUDIENCE` | yes | Both. The membership service's API identifier. Credentials Exchange only checks that `SERVICES` doesn't list it | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `MEMBERSHIP_CLIENT_ID` | yes | Both. The client ID of the credential the Action calls the membership service with. Credentials Exchange only checks that `SERVICES` doesn't hold it | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `MEMBERSHIP_CLIENT_SECRET` | yes | Post Login. That credential's client secret | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `CODE_FORM_ID` | no | Post Login. The Auth0 ID of the code form: letters, digits, `_` and `-`. Without it nobody is asked for a code, and someone without access is refused | @spec(framework-runtime:requirements.memberships.invited-people-only) |

`SERVICES` holds one object per service. The IDs here are made up:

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
      }
    ]

- `SERVICES audience`: the service's API identifier, a non-empty
  string. No two entries have the same one, and none has
  `MEMBERSHIP_AUDIENCE`.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `SERVICES adminUiClientId`: optional, and always together with
  `roles`. The client ID of the app the service's admin page signs in
  through, a non-empty string.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `SERVICES roles`: every role the service declares, as a list of
  GraphQL names, none listed twice and `CHAT` among them. `SCRIPT` may
  be listed and no person ever gets it.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `SERVICES script`: optional. The service's script credential: its
  `clientId`, a non-empty string, and the `userId` and
  `tenancyGroupId` it gets, both in wire form.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)

An entry is at fault when a field in it is missing or not in this
form, when it has a field not named here, or when a client ID in it is
`MEMBERSHIP_CLIENT_ID` or is anywhere else in `SERVICES` too. Every
entry that shares an audience or a client ID with another is at fault.
A fault counts for its own service alone, and the other services go on
working. An entry that isn't an object, or whose `audience` can't be
read, belongs to no service that can be told, so its service's tokens
are left unchanged. The one fault that reaches further is listing
`MEMBERSHIP_AUDIENCE`: the Action's own token is then refused too, and
every sign-in says to try again.

Auth0 allows a secret 4096 characters. Written with no spaces and a
55-character audience, an entry with everything in it takes about 290,
so 14 services fit, or 27 with an admin page and no script. The Action
doesn't check the length.

## Reads

Of the event, only these fields besides the secrets. Each comparison
is exact.

- `event.resource_server.identifier`: every handler. The token is for
  a listed service only when this equals its `audience`. Everything
  below about "the service" is about that entry of `SERVICES` and no
  other, so one service's admin page app or script counts for nothing
  in another's token.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `event.user.user_id`: Post Login. Sent as `subject`. The login is
  refused when it isn't a non-empty string.
  @spec(framework-runtime:requirements.memberships.one-sign-in)
- `event.user.identities`: Post Login. The login is refused unless
  this is an array of exactly one element. A second one means that
  Auth0 linked two logins, and either could be the one that signed in.
  A person's ways to sign in are joined in the membership service and
  never in Auth0. Which provider it is never refuses anyone.
  @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in)
  @spec(framework-runtime:requirements.memberships.one-sign-in)
- `event.user.email`: Post Login. Sent as `email` only when the one
  identity's `provider` is `google-oauth2` and
  `event.user.email_verified` is `true`. Any other login leaves it
  out.
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `event.user.email_verified`: Post Login. When it is `true`, the
  address is also sent as `verifiedEmail`, whichever way the person
  signed in. When it isn't, no address is sent at all, and a login
  whose one identity's `provider` is `auth0`, which is an email
  address and a password, is refused. Any other login is asked about
  without one, and the membership service lets it in only when it
  knows the login already.
  @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in)
- `event.client.client_id`: in Post Login, the sign-in is the admin
  page's only when this equals the service's `adminUiClientId` and the
  protocol is `oidc-basic-profile`. In Credentials Exchange, the
  credential is the script's only when this equals the service's
  `script.clientId`.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `event.transaction.protocol`: Post Login. `oidc-basic-profile` is
  Auth0's name for a sign-in by authorization code. With any other
  value, a refresh's `oauth2-refresh-token` included, nobody gets
  more than `CHAT` and no form is shown.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `api.redirect.canRedirect()`: `onExecutePostLogin`. The form is
  shown only when it gives `true`. Auth0 documents that it doesn't for
  a refresh or a request with `prompt=none`.
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `event.prompt`: the continue handler. The code is
  `event.prompt.fields.code`, with white space around it taken
  off, and only when `event.prompt.id` equals `CODE_FORM_ID`. A
  code that is missing, empty or over 200 characters is refused
  without asking the membership service.
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `membership-service resolveSignIn`: a `POST` of one JSON-RPC 2.0
  call to `<MEMBERSHIP_SERVICE_URL>/jsonrpc`, with the arguments
  `audience` (the service's), `issuer`, `subject` and, when
  there is one, `email` and `verifiedEmail`. Its answer is checked as
  below.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `membership-service answers`: a good one is HTTP 200 with the call's
  `id` and a `result.signIn` that has `userId` in wire form, a `role`
  of `ADMIN` or `MEMBER`, at least one tenancy group, each with
  `tenancyGroupId` in wire form and listed once and a `name` that is a
  string, and a `defaultTenancyGroupId` that is listed. A declared
  error is JSON-RPC error -32009 whose `data.errors` has exactly one
  entry, told by its `__typename`. The ones expected are
  `VerifiedAddressNeeded` and `InviteNeeded` from either operation,
  and `CodeRefused` from `useSignInCode`. `InviteNeeded` may name an
  `existingAccountProvider`; absent counts as `null`. Anything else is
  an odd answer.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `api.cache`: Post Login. The Action's own token for the membership
  service and when it was asked for, under a key that names
  `MEMBERSHIP_CLIENT_ID`. It is kept until 5 minutes before it
  expires, 24 hours at most, and not at all when the two are over 4096
  bytes. Auth0 may drop it sooner. A cache that fails counts as empty.
  Tenancy groups are never cached.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `Auth0 oauth/token`: when no token is cached, a client credentials
  request with `MEMBERSHIP_CLIENT_ID`, `MEMBERSHIP_CLIENT_SECRET` and
  `MEMBERSHIP_AUDIENCE`. When the membership service answers 401 to a
  cached token that was asked for 10 minutes ago or more, a new one is
  asked for and the call is made once more. A 401 to a newer token
  ends the run, and the token stays cached. So one run asks for one
  token at most, and while the service refuses every token, one is
  asked for every 10 minutes at most, however many people sign in,
  as long as Auth0 keeps the cache.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)

One handler run spends at most 10 seconds on all its calls together,
the second try included, within the 20 Auth0 gives a trigger. No
redirect is followed.

## Writes

Below, `<ns>` is the value of `CLAIM_NAMESPACE`. The claims are set on
the access token, through `api.accessToken.setCustomClaim`, the first
three always together.

- `<ns>user_id`: `userId` from the membership service, or
  `script.userId` from Credentials Exchange.
  @spec(framework-runtime:requirements.memberships.one-sign-in)
- `<ns>tenants`: an object from each group's ID to the person's roles
  there, which are the same in every group: every role in the
  service's `roles` but `SCRIPT`, in their order, when the service's
  `role` for them is `ADMIN` and the sign-in is the admin page's, and
  `["CHAT"]` otherwise. `SCRIPT` is for programs, so no person gets
  it. From Credentials Exchange, `script.tenancyGroupId` with
  `["SCRIPT"]`.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `<ns>default_tenant`: `defaultTenancyGroupId`, or
  `script.tenancyGroupId` from Credentials Exchange.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `<ns>tenant_names`: an object from each group's ID to its name,
  as the membership service gives it. For display only. Left out
  whole when the four claims together would be over 4096 bytes, and
  never set from Credentials Exchange.
  @spec(framework-runtime:requirements.memberships.named-groups)
- `api.prompt.render`: `render(CODE_FORM_ID, { vars: { explanation }
  })`. The explanation is one of a few fixed texts. It says that this
  way of signing in can't use the service yet or, when there is an
  `existingAccountProvider`, that the person already has an account
  here, which provider it signs in with, to sign in that way instead,
  and that only a code made for that account works.
  @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in)
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `membership-service useSignInCode`: called once by the continue
  handler, as `resolveSignIn` is, with `code` besides. The Action
  can't tell an invite from a code that adds a way to sign in, and
  treats them alike. A 401 is treated as above.
  @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in)
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `api.access.deny`: refuses the login or token request with a
  sentence for the person. Post Login calls `deny(reason)`,
  Credentials Exchange `deny('server_error', reason)`. The reason is
  a fixed text, one for each way to end, provider and set of secrets
  at fault, and holds nothing
  from the event, the form or the membership service, and no
  secret's value. Its wording may change.
  @spec(framework-runtime:requirements.memberships.invited-people-only)
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `log`: one line, through `console.log`, when a request is refused
  with "try again", and whenever `SERVICES` as a whole can't be read.
  It names the step and how it failed: an HTTP status, a JSON-RPC
  code, that it timed out, wasn't reached or answered oddly, or only
  that something unexpected failed. It never holds a code, an address,
  a name, an ID, a token, a credential or any part of `SERVICES`.
  Nothing parses it, and nothing else is logged.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `nothing else`: no claim on the ID token, no scope added or
  removed, and no change to the user's profile or metadata.
  @spec(partly: "framework-runtime:requirements.memberships.current-groups-in-token")

## Exit codes

A handler has no exit code. The first of these that applies is how it
ends. Apart from `claims set`, only `denied: try again` may leave a
claim set. The claims' size is the length in UTF-8 of one JSON object
that holds them and nothing else, with no spaces between its parts.

| Code | Meaning | Serves |
| --- | --- | --- |
| `unchanged: services unreadable` | `SERVICES` is not set, isn't JSON, or isn't a list. No audience can then be told apart, and refusing would block every login on the tenant. So nothing is set, refused or called, for any token, and one line is logged. Every listed service refuses the unchanged token | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `unchanged: another service` | The token is for no audience in `SERVICES`. Nothing is set, refused, called or logged | @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `denied: secrets` | A shared secret the trigger needs is not set or not in the form Environment gives, or the service's own entry in `SERVICES` is at fault. The reason names every secret and every field of the entry at fault, whoever is asking. A fault in another service's entry changes nothing | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `unchanged: not known` | Credentials Exchange only. The credential is not the service's script, or the service has none. Another service's script is not known either | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `denied: identity` | Post Login. The user has no ID, or not exactly one identity | @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `denied: address not verified` | Post Login. An email-and-password login whose address isn't verified, or that has none, whoever it is. The reason asks the person to verify the address and sign in again, or says that the account has no email address and to sign in another way. The membership service isn't asked | @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `denied: verified address needed` | Post Login. The answer is `VerifiedAddressNeeded`: the membership service doesn't know the login, and no verified address came with it. The reason asks the person to verify their address with that account and sign in again. No form is shown. After a code was typed it is the same reason, which tells nothing about the code, because the service answers so before it looks at one | @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `form shown` | `onExecutePostLogin` only. The answer is `InviteNeeded`, `CODE_FORM_ID` is set and the login is interactive, as Reads says. The login waits for the form | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `denied: invite needed` | `onExecutePostLogin` only. The answer is `InviteNeeded` with no `existingAccountProvider`, and no form can be shown. The reason says that an invite is needed | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `denied: existing account` | `onExecutePostLogin` only. The answer is `InviteNeeded` with an `existingAccountProvider`, and no form can be shown. The reason says that the person already has an account here that signs in with that provider, by name for the ones the Action knows, and to sign in that way instead | @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `denied: code` | `onContinuePostLogin` only. The code can't be sent, or the answer is `CodeRefused` or `InviteNeeded`, whatever `existingAccountProvider` it has. One reason for all of them, which says that an invite is needed and to sign in again to try another code. The form is not shown again in the same login | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `denied: try again` | Every handler. The membership service or the Action's token request can't be reached, is too slow, refuses the Action or answers oddly, or anything else in the handler throws. The reason says to try again shortly. A claim may have been set before the refusal, and no token is issued with it | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `denied: size` | The claims are over 4096 bytes even without `<ns>tenant_names`. Nothing is shortened | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `claims set` | Every other case | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `rejects` | Only when Auth0's `api.access.deny` itself throws. That error reaches Auth0 unchanged | @spec(partly: "framework-runtime:requirements.memberships.current-groups-in-token") |
