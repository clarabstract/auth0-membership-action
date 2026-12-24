# membership-service: the two operations the Action calls

Draft, 2026-12-24, written before the service's own contract so both can
be built at once. The service's `spec/schema.graphql` replaces it.

JSON-RPC 2.0, `POST <service address>/jsonrpc`, bearer token with the
scope `<service name>:write`, role `SCRIPT`. Both are mutations declared
idempotent, and both take:

| Argument | Type | What it is |
| --- | --- | --- |
| `audience` | `String!` | The audience of the service being signed in to |
| `issuer` | `String!` | The token issuer, as in a token's `iss` |
| `subject` | `String!` | The issuer's own ID for the login |
| `email` | `String` | The Google address, only when the login is a Google one and the address is verified; otherwise left out |

- `resolveSignIn(audience, issuer, subject, email)`
- `useSignInCode(audience, issuer, subject, email, code: String!)`

Both answer with a payload whose `signIn` is, on success:

- `userId`: ID, the person's internal user ID
- `defaultHouseholdId`: ID
- `households`: a non-empty list of `{ householdId: ID, name: String, role: ADMIN | MEMBER }`

Or with one declared error:

- `InviteNeeded`, from either: this login can't use this service, and no
  waiting address matches it. Says nothing about why.
- `CodeRefused`, from `useSignInCode` only: the code is unknown, used,
  lapsed, withdrawn or for another service, never saying which.

`resolveSignIn` accepts a waiting address by itself. `useSignInCode` for
someone who can already use the service answers as `resolveSignIn` does and
leaves the code unused.
