# auth0-membership-action

![AI-DECLARATION: auto](https://img.shields.io/badge/䷼%20AI--DECLARATION-auto-ede9fe?labelColor=ede9fe)

> **Status: contract approved, code not reviewed by a person.** The owner
> approved the contract on 2026-12-27. Claude, an AI coding agent, wrote the
> code, the tests and this page to it, and no human has reviewed them. It has
> never run inside a real Auth0 tenant or against the real membership service,
> whose new version isn't built yet. Details in
> [AI-DECLARATION.md](AI-DECLARATION.md).

Auth0 Action code, installed once per Auth0 tenant for all of our services.
Each time Auth0 issues a token for a service in its settings, at a sign-in or a
renewal, it asks our membership service who signed in, which tenancy groups
they are in and which roles they have, and writes that into the token. It lets
the owner into the membership service itself without asking it. Someone who has
to do something first, verify their address or type a code, is shown one form.
Tokens for anything else pass through unchanged.

Two files are installed:

- [membership-action.cjs](membership-action.cjs): the Action, CommonJS with no
  dependencies.
- [sign-in-form.json](sign-in-form.json): the form and its two flows.

The contract is [spec/cli.md](spec/cli.md). It says exactly who gets what, what
each setting means and how every sign-in can end. This page is how to install it
and what to know when running it.

## What it does

| Who | Gets |
| --- | --- |
| The owner, on the membership service's own admin page, with their Google account | every role there. Nothing is asked over the network, so it works while the membership service is down |
| Anyone else, for the membership service | a refusal |
| A member of another service | their user ID, all their tenancy groups with names, their default one, and in each `CHAT` and the other roles the owner gave them |
| An admin of the service | the same, with every role the service declares |
| Someone new whose address isn't verified | the form: a code by email, then an invite code if they have one. Without an email provider, a refusal that says to verify it with their provider |
| Someone who needs an invite | the form's code screen |
| Someone who gets in, with an address that isn't verified | the form offers to verify it, and can be skipped |
| Anyone, when a form can't be shown (a renewal, a silent sign-in) and they need one | a refusal that says what to do |
| A sign-in through the admin pages' app, or one that asks for the admin scope, that doesn't go back to the service's own addresses | a refusal |
| Anyone, while the membership service is down, slower than 10 seconds in all, or answers oddly | `Signing in isn't working right now. Try again in a few minutes.` Apps may compare that text |

If the claims would be over 4096 bytes, the names are left out. If they are
still over, the sign-in is refused.

## Install in Auth0

The whole list of what an installer has to see to is in the contract under
[Usage](spec/cli.md#usage), with the trials to do on the real tenant first. In
short:

1. **The key.** Make a P-256 key pair for this Action alone. The membership
   service gets the public half, as a fixed caller with the issuer
   `https://auth0-membership-action.invalid/`. The private half goes into the
   Action's secret and nowhere else: not a file, a log or a record.
2. **The form.** `sign-in-form.json` holds `{ form, flows }`. Create the two
   flows with the Management API's create-flow call, put the IDs Auth0 gives
   them in place of `#FLOW-1#` and `#FLOW-2#` everywhere in `form`, and create
   the form with the create-form call. It needs no stored credential.
3. **The settings block.** Replace the two empty strings in
   `membership-action.cjs`, each on its own line, as `JSON.stringify` writes
   them. `SETTINGS` is JSON text, so it is stringified twice:

   ```js
   const filled = source
     .replace('const MEMBERSHIP_AUDIENCE = "";', () => `const MEMBERSHIP_AUDIENCE = ${JSON.stringify(audience)};`)
     .replace('const SETTINGS = "";', () => `const SETTINGS = ${JSON.stringify(JSON.stringify(settings))};`);
   ```

   An example of `settings`, and what each field means, is under
   [Environment](spec/cli.md#environment). `membershipService.logoAddress`
   may be left out. It is the `https://` address of a PNG or JPEG that anyone
   can load, shown 64 pixels wide at the top of the form's message.
4. **The Action.** One Action on Login / Post Login (v3), Node 22, with the
   filled-in file and the one secret `MEMBERSHIP_SIGNING_KEY`, the private key
   as a JSON Web Key. Deploy it and bind it into the Login flow.

Each further service is one more entry in `services`.

### What a mistake in the settings does

| Mistake | Effect |
| --- | --- |
| Nothing filled in | No token changes. Each sign-in logs a line |
| `SETTINGS` isn't JSON, or has no `services` list | No service's token gets its claims, so every service refuses them. The membership service refuses everyone, except that a missing list alone doesn't keep the owner out |
| A fault in one service's entry, or an audience listed twice | That service's sign-ins are refused. The others work |
| A fault in a field about asking the membership service, or in the key | Every listed service's sign-ins are refused. The owner still gets in to the membership service |
| A fault in a field about the owner's way in | The owner is refused there. The services still work, unless it is `tokenIssuer`, which both use |
| `logoAddress` isn't in its form | The message has no picture, and nobody is stopped. The log says so when the form is shown with `sendsMessages` true |
| A service isn't listed, or its audience is misspelt | Its tokens are left unchanged, so it refuses them. Nothing is logged |

The person is told only that signing in isn't set up right. The Action's log at
Auth0 names the field.

### Signing in as someone else after a refusal

Auth0 keeps the browser signed in after an Action refuses a login, so the next
sign-in would silently use the same login. That is why the form and most
refusals give the sign-out address, `<tokenIssuer>v2/logout`.

## Try on the real tenant first

The contract lists trials that have to pass before anything relies on them.
Auth0 also doesn't document some things the form is built on, so look at these
with them, with `sendsMessages` true on a throwaway sign-in.

One trial on 2026-12-27, on the free plan with a Gmail SMTP provider, showed
that Auth0 accepts the form, that the first message goes out at once at start
`password`, that a wrong code doesn't get through, and that
`event.prompt.vars.verified_address` reaches the Action after a good one. Its
two flows were joined into one for that trial. Still to look at:

- When sending fails, the message screen says so.
- A too old or used-up message code shows its error on the message screen, and
  the person stays there.
- `event.prompt.fields.code` reaches the Action from the code screen.
- An address or service name with `<` or `&` in it shows as text on the screens.
  In the email a service name does, in the subject and the body.
- The resend button waits a minute, also before its first use, and stops after
  3 messages.
- The sign-out link opens in the same tab.
- With a `logoAddress` the message shows the picture, and without one it has no
  empty or broken picture. Auth0 doesn't say whether a form's message takes
  `{% if %}`. A request sent again with an added `logo_address` gets no other
  picture in.
- Whether the code in a message can be read in Auth0's own flow records. The
  form doesn't mask it there, because Auth0 doesn't say whether a masked code
  would still reach the email.

After a good message code, a screen of its own asks whether the person has a
code to type. Auth0 wants every field's ID to be
unique and refuses a form that leads back to an earlier step, so one code field
can't be required at one start and optional at another.

## Limits of the free plan

- **5 Actions and Forms together** ([pricing](https://auth0.com/pricing)). This
  takes one Action and one form.
- **Messages need an email provider of the tenant's own.** Until there is one,
  `sendsMessages` stays false and email-and-password sign-in stays off. Whether
  the free plan lets a form send a message at all isn't known; the price list
  has "Email Workflow" as not available there.
- It takes no machine-to-machine tokens: the Action signs its own.

## Guessing codes

Each guess of an invite code costs a whole sign-in through Auth0, and every
wrong one gets the same answer. Nothing counts them. What protects such a code
is that it is made of at least 60 random bits. The code in a message has 6 digits, works for 5 minutes
in the one sign-in that asked for it, and allows 40 tries at most over 4
messages.

## When sign-ins fail

A refusal that says to try again, or that signing in isn't set up right, also
writes one line to the Action's log in Auth0, such as `Membership Action:
resolveSignIn got HTTP 401.` or `Membership Action: settings missing or
malformed: services adminScope.` A line holds no code, address, ID, token, key
or value from the settings.

`HTTP 401` means that the membership service doesn't accept the Action's key:
the public half there isn't this private key's, or the two clocks are too far
apart.

## Tests

```
npm install
npm test
```

They fill in the settings block as an installer would and run both handlers with
a fake `event` and `api` against a fake membership service on a local HTTP
server, which checks the signature and claims of every token. The claims go
through `jwt-tenant-auth`'s real token check. The form is checked by walking
every path through it. `jwt-tenant-auth` is a sibling dev dependency, copied in
without running its scripts (`.npmrc`), so it has to be built already.

There is no test against the real membership service yet, because the version
this contract calls isn't built. The one for the older version is in git
history (`test/with-membership-service.test.ts`), to be brought back then.
