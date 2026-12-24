<!-- format: https://github.com/clarabstract/spec-component/blob/v0.3/references/script.md -->
# auth0-membership-action

An Auth0 Action that asks the membership service who signed in and
which tenancy groups they are in, and puts that into the access tokens
of the one service it is installed for. Every other service's tokens
pass through it unchanged.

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

The membership service needs the Credentials Exchange half too, for
the credential this Action calls it with: `SERVICE_AUDIENCE` is then
the membership service's own audience and `SCRIPT_CLIENT_ID` is this
Action's `MEMBERSHIP_CLIENT_ID`. That half never calls the membership
service, so nothing goes round in a loop.

Whoever installs it sees to these things the Action can't check:

- The service's own schema declares the roles `CHAT` and `SCRIPT`,
  and `SERVICE_ROLES` names every role it declares.
- `CLAIM_NAMESPACE` and `SERVICE_AUDIENCE` are the very strings the
  service's token check has as its `namespace` and `audience`. With
  another audience every token is left unchanged, and nothing is
  refused to show it.
- `TOKEN_ISSUER` is the `iss` of the tokens the tenant issues, and
  the issuer the membership service knows people by. When people sign
  in through a custom domain, it is that domain. Changing it later
  makes everyone a stranger.
- The app `ADMIN_UI_CLIENT_ID` names is used by the service's admin
  page and nothing else. Its callback addresses are that page's own,
  written out in full. Its allowed web origins and CORS origins are
  empty or that page's origin. Its only grant is authorization code
  with PKCE, with no refresh token grant. A client ID is public, so a
  looser app would let a sign-in elsewhere get every role.
- The client `MEMBERSHIP_CLIENT_ID` names is authorized for the
  membership service's API alone, with its write scope alone, and is
  not the service's own script credential.
- Nothing else that runs while Auth0 issues a token writes a claim
  whose name starts with `CLAIM_NAMESPACE`.
- No app has a multi-resource refresh token policy, and nothing on
  the tenant links accounts automatically.
- Every way to sign in that is turned on proves who the person is. The
  Action takes any of them, and leaves it to the membership service
  which account each belongs to. It never goes by an address to say
  so.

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
trimmed or changed in case. "Both" means both triggers. Each trigger
ignores the other's secrets, so both Actions may be given all of
them. Only `MEMBERSHIP_CLIENT_SECRET` is truly secret.

An ID in wire form is a `WireId` of jwt-tenant-auth's contract. A web
address here starts with `https://`. One that starts with
`http://127.0.0.1` is taken too, for tests.

| Variable | Required | Meaning | Serves |
| --- | --- | --- | --- |
| `CLAIM_NAMESPACE` | yes | Both. What the claim names start with, as jwt-tenant-auth's `Auth0ClaimsMapping` has it. Only checked to be set | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `SERVICE_AUDIENCE` | yes | Both. The API identifier of the one service the Action is installed for | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `TOKEN_ISSUER` | yes | Post Login. The tenant's issuer: a web address with no path, ending in `/`. Sent as `issuer`, and `<TOKEN_ISSUER>oauth/token` is where the Action gets its own token | @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `MEMBERSHIP_SERVICE_URL` | yes | Post Login. The membership service's address: a web address with no path, with or without the `/` at the end | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `MEMBERSHIP_AUDIENCE` | yes | Post Login. The membership service's API identifier | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `MEMBERSHIP_CLIENT_ID` | yes | Post Login. The client ID of the credential the Action calls the membership service with | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `MEMBERSHIP_CLIENT_SECRET` | yes | Post Login. That credential's client secret | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `CODE_FORM_ID` | no | Post Login. The Auth0 ID of the code form: letters, digits, `_` and `-`. Without it nobody is asked for a code, and someone without access is refused | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `ADMIN_UI_CLIENT_ID` | with `SERVICE_ROLES` | Post Login. The client ID of the app the service's admin page signs in through | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `SERVICE_ROLES` | with `ADMIN_UI_CLIENT_ID` | Post Login. Every role the service declares, each once, with one space between them, such as `CHAT SCRIPT`. A role is a GraphQL name | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `TENANCY_GROUP_ID` | yes | Credentials Exchange. The script's fixed tenancy group, in wire form | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `SCRIPT_CLIENT_ID` | yes | Credentials Exchange. The client ID of the service's script credential | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `SCRIPT_USER_ID` | yes | Credentials Exchange. The internal user ID the script gets, in wire form | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |

## Reads

Of the event, only these fields besides the secrets. Each comparison
is exact.

- `event.resource_server.identifier`: every handler. The token is for
  the service only when this equals `SERVICE_AUDIENCE`.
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
  address and a password, is refused. Any other login may still use
  a code.
  @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in)
- `event.client.client_id`: in Post Login, the sign-in is the admin
  page's only when this equals `ADMIN_UI_CLIENT_ID` and the protocol
  is `oidc-basic-profile`. In Credentials Exchange, the credential
  is the script's only when this equals `SCRIPT_CLIENT_ID`.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `event.transaction.protocol`: Post Login. `oidc-basic-profile` is
  Auth0's name for a sign-in by authorization code. With any other
  value, a refresh's `oauth2-refresh-token` included, nobody gets
  more than `CHAT` and no form is shown.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `event.transaction.prompt`: Post Login, and with it
  `event.request.query.prompt` and `api.redirect.canRedirect()`. The
  form is shown only when neither prompt holds `none` and
  `canRedirect()` gives `true`.
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `event.prompt`: the continue handler. The code is
  `event.prompt.fields.code`, with white space around it taken
  off, and only when `event.prompt.id` equals `CODE_FORM_ID`. A
  code that is missing, empty or over 200 characters is refused
  without asking the membership service.
  @spec(framework-runtime:requirements.memberships.invited-people-only)
- `membership-service resolveSignIn`: a `POST` of one JSON-RPC 2.0
  call to `<MEMBERSHIP_SERVICE_URL>/jsonrpc`, with the arguments
  `audience` (`SERVICE_AUDIENCE`), `issuer`, `subject` and, when
  there is one, `email` and `verifiedEmail`. Its answer is checked as
  below.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `membership-service answers`: a good one is HTTP 200 with the call's
  `id` and a `result.signIn` that has `userId` in wire form, a `role`
  of `ADMIN` or `MEMBER`, at least one tenancy group, each with
  `tenancyGroupId` in wire form and listed once and a `name` that is a
  string, and a `defaultTenancyGroupId` that is listed. A declared
  error is JSON-RPC error -32009 whose `data.errors` has exactly one
  entry, told by its `__typename`. `InviteNeeded` may name an
  `existingAccountProvider`; absent counts as `null`. Anything else is
  an odd answer.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `api.cache`: Post Login. The Action's own token for the membership
  service, under a key that names `MEMBERSHIP_CLIENT_ID`. It is kept
  until 5 minutes before it expires, 24 hours at most, and not at
  all when it is over 4096 bytes. Auth0 may drop it sooner. A cache
  that fails counts as empty. Tenancy groups are never cached.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `Auth0 oauth/token`: when no token is cached, a client credentials
  request with `MEMBERSHIP_CLIENT_ID`, `MEMBERSHIP_CLIENT_SECRET` and
  `MEMBERSHIP_AUDIENCE`. When the membership service answers 401, the
  token is dropped, a new one is asked for and the call is made once
  more, and never a third time.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)

One handler run spends at most 10 seconds on all its calls together,
the second try included, within the 20 Auth0 gives a trigger. No
redirect is followed.

## Writes

Below, `<ns>` is the value of `CLAIM_NAMESPACE`. The claims are set on
the access token, through `api.accessToken.setCustomClaim`, the first
three always together.

- `<ns>user_id`: `userId` from the membership service, or
  `SCRIPT_USER_ID` from Credentials Exchange.
  @spec(framework-runtime:requirements.memberships.one-sign-in)
- `<ns>tenants`: an object from each group's ID to the person's roles
  there, which are the same in every group: every role in
  `SERVICE_ROLES`, in its order, when the service's `role` for them is
  `ADMIN` and the sign-in is the admin page's, and `["CHAT"]`
  otherwise. From Credentials Exchange, `TENANCY_GROUP_ID` with
  `["SCRIPT"]`.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `<ns>default_tenant`: `defaultTenancyGroupId`, or `TENANCY_GROUP_ID`
  from Credentials Exchange.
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
  treats them alike. A 401 is tried again as above.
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
- `log`: one line, through `console.log`, when a sign-in is refused
  because the membership service or the Action's own token request
  failed. It names the step and how it failed: an HTTP status, a
  JSON-RPC code, or that it timed out, wasn't reached or answered
  oddly. It never holds a code, an address, a name, an ID, a token
  or a credential. Nothing parses it, and nothing else is logged.
  @spec(framework-runtime:requirements.memberships.current-groups-in-token)
- `nothing else`: no claim on the ID token, no scope added or
  removed, and no change to the user's profile or metadata.
  @spec(partly: "framework-runtime:requirements.memberships.current-groups-in-token")

## Exit codes

A handler has no exit code. The first of these that applies is how it
ends. No claim is set in any but `claims set`. The claims' size is the
length in UTF-8 of one JSON object that holds them and nothing else,
with no spaces between its parts.

| Code | Meaning | Serves |
| --- | --- | --- |
| `unchanged: another service` | `SERVICE_AUDIENCE` is not set, or the token is not for that service. Nothing is set, refused or called | @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `denied: secrets` | A secret the trigger needs is not set or not in the form Environment gives, or only one of `ADMIN_UI_CLIENT_ID` and `SERVICE_ROLES` is set. The reason names every secret at fault, whoever is asking | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `unchanged: not known` | Credentials Exchange only. The credential is not the script's | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `denied: identity` | Post Login. The user has no ID, or not exactly one identity | @spec(framework-runtime:requirements.memberships.one-sign-in) |
| `denied: address not verified` | Post Login. An email-and-password login whose address isn't verified, whoever it is. The reason asks the person to verify the address and sign in again. The membership service isn't asked | @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `form shown` | `onExecutePostLogin` only. The answer is `InviteNeeded`, `CODE_FORM_ID` is set and the login is interactive, as Reads says. The login waits for the form | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `denied: invite needed` | `onExecutePostLogin` only. The answer is `InviteNeeded` with no `existingAccountProvider`, and no form can be shown. The reason says that an invite is needed | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `denied: existing account` | Post Login. The answer is `InviteNeeded` with an `existingAccountProvider`, and no form can be shown or the form was already used. The reason says that the person already has an account here that signs in with that provider, by name for the ones the Action knows, and to sign in that way instead | @spec(framework-runtime:requirements.memberships.several-ways-to-sign-in) |
| `denied: code` | `onContinuePostLogin` only. The code can't be sent, or the answer is `CodeRefused`, or `InviteNeeded` with no `existingAccountProvider`. One reason for all of them, which says that an invite is needed and to sign in again to try another code. The form is not shown again in the same login | @spec(framework-runtime:requirements.memberships.invited-people-only) |
| `denied: try again` | Post Login. The membership service or the Action's token request can't be reached, is too slow, refuses the Action or answers oddly. The reason says to try again shortly | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `denied: size` | The claims are over 4096 bytes even without `<ns>tenant_names`. Nothing is shortened | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `claims set` | Every other case | @spec(framework-runtime:requirements.memberships.current-groups-in-token) |
| `rejects` | No case is deliberate. An error thrown by Auth0's `api`, other than by its cache, reaches Auth0 unchanged, and Auth0 is relied on to refuse that login or token request | @spec(partly: "framework-runtime:requirements.memberships.current-groups-in-token") |
