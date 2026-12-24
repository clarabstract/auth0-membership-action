# jsonrpc-surface: calls and errors

Copied from the README of jsonrpc-surface at 4d4ff1a. Links point there.

## Methods and params

Each operation is a method named exactly after it (queries and mutations
alike). Params are named: an object of the operation's arguments, taken as
it is, explicit nulls included. No params means no arguments. The
`idempotencyKey` of a mutation the schema doesn't declare idempotent is an
ordinary param. Values use the framework's wire forms (IDs, dates,
date-times, decimals) as on every surface.

The result is the runner's `result`, sent unchanged: every field of the
operation's response shape in wire form, with each link to another entity as
that entity's bare ID (a list of links as a list of IDs).

```json
{"jsonrpc":"2.0","id":1,"method":"addNote","params":{"body":"hi","colour":"RED","folderId":"01..."}}
{"jsonrpc":"2.0","id":1,"result":{"note":{"id":"01...","body":"hi","colour":"RED","folder":"01...","alsoIn":[]},"errors":[]}}
```

A request is `POST /jsonrpc` with `Content-Type: application/json` (UTF-8)
and a bearer token. A call without an `id` is a notification: it runs and
gets no reply (a lone notification, or a batch of only notifications, gets
`204`).

## Errors

Codes are the `jsonrpc` column of the runner's outcome table, plus the
specification's own. Every error has `code` and `message`; a declared error
or not-found also has `data`, the payload itself (`{ errors: [{ __typename,
message, ...fields }] }`), so a caller branches on `__typename`.

| Outcome | Code |
|---|---|
| Body isn't valid UTF-8 JSON | -32700 |
| Not a valid call (not an object, `jsonrpc` not `"2.0"`, `method` not a string, `id` not a string, number or null, `params` present but not an object or array); an empty batch; a batch over the cap | -32600 |
| Unknown method | -32601 |
| A request the surface can't take (HTTP 405, 406, 415, 413); a `Tenant-Id` header that isn't an ID, or a request naming no tenant when the token marks no default and the token check can't choose one (HTTP 400); params by position, a param the operation doesn't take, or bad input (malformed value, missing argument, a handler's `badInput`) | -32602 |
| Not found: a well-formed ID that matches nothing, or a declared `NotFound` | -32004 |
| A declared error in the payload | -32009 |
| A role or scope not allowed, or a tenant the token doesn't list | -32003 |
| An unexpected failure | -32603, `Unexpected error.` and nothing else |
| No valid token | 401 |

An invalid call is answered with its `id` when that can be read, else
`null`. A notification that is itself invalid gets the -32600 reply (it
can't be known to be one); a valid notification that fails gets nothing.

**HTTP.** JSON-RPC results and errors are `200`. Refusals before the body is
read carry the HTTP status that names the reason and a JSON-RPC error body
with a null id (code -32602, bad input, for 405, 406, 415 and 413): the token check's (401 with `WWW-Authenticate: Bearer`; its
bad-input and tenant-not-named refusals are 400 with -32602, its not-allowed 403 with -32003; its failure 500), 405 with `Allow: POST`, 406 (an `Accept` that
rules out JSON), 415 (not `application/json`, a charset other than
UTF-8, a `Content-Encoding` other than `identity`, or a `Transfer-Encoding`
other than `chunked`: the body is never decompressed, so the size limit is on
the bytes that are parsed), 413. Every token check refusal, 401 included, has
a body of at most 1 KiB: a message that would make it longer gives way to a
fixed one. These carry `Connection: close` and the socket is closed once
the answer is written (`answerAndClose` from
[node-http-refusal](../node-http-refusal)), so nothing more is read. `100 Continue` is sent only after the token check
and every header check. Requests pipelined on one connection are taken in
turn. That order (turn, checks, refusal or `100 Continue`, then the body) is
node-http-refusal's `admitRequest`, called with the surface's checks. A token check that throws is logged by
jwt-tenant-auth's `callerOrRefusal`.

