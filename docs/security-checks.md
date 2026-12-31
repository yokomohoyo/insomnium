# Security checks

The response pane's **Security** tab lists what a response says about the security of the API that sent it. The number on the tab is how many things it found, with what the [tests](#security-tests) found once they've been run; it's red when one of them is high, and orange when one is medium.

Each finding has a severity (high, medium, low or info), what it was found in, why it matters, and the risk it comes under in the [OWASP API Security Top 10](https://owasp.org/API-Security/editions/2023/en/0x11-t10/).

## What it looks for

In transit:

- A request sent over plain http (high when it carried credentials). Hosts on this computer or a private network are left alone.
- A connection made with SSL 3, TLS 1.0 or TLS 1.1.
- No `Strict-Transport-Security` header over https.

Credentials:

- A credential in the URL: a user name and password, or a query parameter such as `token` or `api_key`.
- A JSON Web Token, in the request's `Authorization` header or the response's body, that is unsigned (`alg` is `none`) or has no expiry.

Headers and cookies:

- No `X-Content-Type-Options: nosniff`.
- CORS that allows any origin with credentials, or the `null` origin.
- Headers that name the server's software: `Server` with a version, `X-Powered-By`, `X-AspNet-Version`.
- An authenticated GET whose response a shared cache may keep (no `no-store`, `private` or `no-cache`).
- An HTML page without a `Content-Security-Policy`, or anything to stop it being framed.
- A cookie set without `Secure`, `HttpOnly` or `SameSite`.

The body:

- A stack trace or a database error.
- JSON fields that look sensitive and have a value, such as `password`, `passwordHash`, `secret`, `ssn` or `cardNumber`.

The findings name headers, cookies, parameters and fields, never a credential's value.

## What it can't tell you

It looks at the one request and response, and sends nothing more to find out. So it can't show what takes trying the API: whether one user can read another's data, whether a rate limit holds, whether an old version of the API is still up. A response with nothing found is one with none of the problems above, not a secure API.

Some of that the tests below can show.

In a design document, the tab also compares the request with the spec, under **Against the spec**: it names the operation that describes the request, or reports the request as one the spec doesn't describe (API9 Improper Inventory Management). Nothing is sent to tell.

## Security tests

Under the findings, **Run Security Tests** tries the API. It sends the request again, changed a little each time, and compares each answer with the request's own:

| Sent | Found when | Risk |
| --- | --- | --- |
| Without its credentials | the answer is the same | API2 Broken Authentication |
| Without its login, but with the app's key beside it (such as `X-Api-Key` or `Ocp-Apim-Subscription-Key`) | the answer is the same | API2 Broken Authentication |
| With its JSON Web Token's signature changed | the answer is the same, and another without the token | API2 Broken Authentication |
| With its JSON Web Token made unsigned (`alg` set to `none`, in four spellings) | the answer is the same, and another without the token | API2 Broken Authentication |
| As another user | they get the same answer | API1 Broken Object Level Authorization |
| With less privilege | it's answered rather than refused | API5 Broken Function Level Authorization |
| With an `Origin` of another site | the answer allows that origin, with credentials | API8 Security Misconfiguration |
| Over plain http, without credentials | it answers rather than refusing or redirecting | API8 Security Misconfiguration |
| With a quote added to a query parameter (the first 3) | the answer shows a database error or a stack trace, or is a 5xx | API8 Security Misconfiguration |
| 100 times in a row (or as many as you set) | no answer is a 429 or has rate limit headers | API4 Unrestricted Resource Consumption |

Each test is listed with what was sent and what came back: found, passed, refused, not run (with why) or unclear.

- **A refusal** is a 401 or a 403. If your API answers 200 and says no in the body, write what it says in **Text that means refused**, in the [Access tab](#who-may-make-which-request) of Security Checks: these tests go by it too.
- **Refused** is for another user, or one with less privilege, who was refused when nothing shows that they were signed in: a login that has ended is refused too. For **Passed**, mark their environment as a [test user](test-users.md) and choose its check request. When they're refused, the request goes to them once more, between two sends of the check request. Both also go signed out, as the check has to need a login.
- **Unclear** means the answer was neither the same nor a refusal: another 2xx, a 404 or a 400, a redirect, a 429, a server error, or no answer. The note says what it was, so it's for you to look at. An outage never counts as a pass.

A token is looked for in the `Authorization` header first, then in other headers, cookies and the URL's query, and the first one found is tested. The request also goes without that token alone, everything else as it was. If it's answered all the same, something else signs the user in, such as a cookie, and the token's tests are unclear rather than a finding. If only the answer's data changes, a changed token has to get the full data to be a finding. The request as it is goes once more at the end, as a login that ended on the way would make every refusal look like care.

A request signed anew each time it's sent, such as with AWS IAM or Hawk, isn't tested with a changed token.

To test as another user, choose an environment in **As another user** that holds that user's credentials. The request is sent to the same URL as before, with the other environment's auth and headers: the first user's data, asked for by the second.

The first user's cookies aren't sent with it. When cookies are what signs a user in, give the cookie a variable as its value in **Cookies**, such as `{{ _.session }}`, and set that variable in each user's environment. With no credentials of its own, the test is skipped and says so.

**With less privilege** is for a request that only some users may make: an admin's report, say. Choose an environment whose user may *not* make it. Choosing one is what says the request is restricted, so anything but a refusal is a finding: high when the answer is the same as with full privilege, medium when it's another answer. Leave it at **Not tested** for a request every user may make.

### Marking what only some users may call

A request or a folder can be marked **Only Some API Users May Call It**, from its menu in the sidebar; **Every API User May Call It** takes the mark off. A folder's mark covers everything in it. Marked requests and folders show a person with a shield, and the mark is the collection's, so a team shares it.

The mark is about the API, not about Insomnium: it says the API is meant to refuse some of its users here, so the security checks try it as one of them. It doesn't limit who can open, edit or send the request, and anyone who can edit the collection can set it or take it off.

- The Security tab of a marked request says so, and asks for the environment to try it with.
- **Security Checks** over a collection tries less privilege on the marked requests alone, and leaves the rest as they are. It says how many are marked before it starts, and afterwards if any went untried because no environment was chosen.
- With nothing marked, choosing the environment says the run's requests are restricted: run it on the folder that holds them.

### The rate limit burst

**Rate limit burst** is how many times in a row the request is sent, looking for a rate limit: 100 unless you change it, 1000 at most. The test stops at the first 429, and sends nothing when the answers already have rate limit headers.

A limit above the burst doesn't show, so set it past the limit you expect: an API that allows 300 a minute needs more than 300. The result says how many were sent and how long they took. A limit counted over a longer time than the burst lasts won't show either.

Set it to 0 to leave the test out, for an API where that many requests cost something.

Things to know before running them:

- **Only test an API you're allowed to test.** The app asks before each run, and says how many requests it may send: 129 at most with the usual burst.
- **Only a GET or HEAD request is tested.** Anything else would change things once more for every test.
- **Nothing they send is kept:** no response in the history, no cookie in the jar. The results stay until the app closes, or the request is edited. **Keep**, beside a finding, saves it with the answer that showed it, masked: see [Findings](findings.md).
- **A test that passes found nothing this once.** It doesn't show the API is secure.
- **The same answer isn't always a problem.** Data that is public, or shared by every user, answers the same to anyone.

For the API's design, a [design document](design-documents.md#owasp-api-security-rules) can be checked against the OWASP API Security rules.

## Check Token

**Check Token**, beside **Run Security Tests**, sees whether the API reads what a JSON Web Token says and not only who signed it. For that it signs the request's own token again, with one thing changed each time:

| Changed | Found when the API still takes it |
| --- | --- |
| It expired an hour ago (`exp`) | high |
| It's valid in an hour (`nbf`) | low |
| It's for another audience (`aud`) | medium |
| It's from another issuer (`iss`) | medium |
| It's signed with HS256 and the public key's text as the secret | high |

Paste what signs the token: the secret (as text, base64 or a JWK), or the private key as PEM or JWK, without a passphrase. It knows HS, RS, PS and ES, with 256, 384 or 512. With only the public key, or its certificate, the last row alone can be tried. If the request sends more than one token, say which in **Token in**.

The key has to be the one that signed the request's token. The app checks that before it sends anything, since with another key every token would be refused, and that would look like care.

The API is then asked three things first. A token with a wrong signature has to be refused: if it isn't, that's the finding, and the rest is not run. The request without the token has to be refused, or answered differently. And the same token signed again, with nothing changed, has to be taken.

A claim the token doesn't have isn't tested, except `nbf`, which is added. No token made here lives longer than the request's own. Up to 14 requests are sent.

The key is used for that run alone. It isn't saved, logged or shown again, and its field is emptied as the run starts, so paste it again for the next.

## Check Sign-Out

**Check Sign-Out** sees whether a login still works after its user has signed out. Choose the request that signs out. Then the app sends:

1. The request as it is, twice, and once without its login, which has to be refused. An app's key beside the login stays. A request with several logins, such as a session cookie and a token, also goes with each of them alone (up to three).
2. The sign-out request, once.
3. The first request again with the old login, three times about a second apart, and once more at the end of the time you allow. Each login that was taken alone before is tried alone again, twice. The result says which.

Up to 19 requests are sent, each on a connection of its own, so that servers behind a load balancer get their turn.

**The session really ends**, perhaps on every device that user has. Use a test account. The dialog says which request it sends, whether it has a body, to which host and as whom, and asks each time. What's secret in its URL is shown as `…`. The login the app has saved for that user no longer works afterwards, so sign in again. If its method, URL or body becomes another than you agreed to, as a script can make it, it isn't sent, and the dialog asks again. If a tag or a script of the tested request would send the sign-out request by itself, nothing is sent. The same goes for a response tag whose request is worked out from a variable, unless its trigger is Never.

**Seconds it may still work** is 0 to 300. At 0, an old login that is still taken after the sign-out is a finding (medium), however soon it ends. Many APIs that use JSON Web Tokens let one work until it expires, so set the time your API means to allow: a login that has ended by then is only noted.

It's unclear, with the reason, when:

- The sign-out was answered with a redirect or with an error in its body, or went without the login that is tried, and that login still works: it may not have signed out.
- The login would have ended by itself about then.
- One of several logins, tried alone, is answered with a new login cookie, as a refresh cookie that works once is. Nothing is signed out then.
- Each answer gives the login's cookie another value. When only the first does, the new value is the one tried.
- The request is answered without a login too, as a cache may do.

The sign-out request is never sent twice. If no answer came, or you stop the run after it, the login may have ended.

## A whole collection

**Security Checks**, in a collection's menu and in a folder's, does this for every HTTP request in it, in the sidebar's order:

- A GET or HEAD is tested, and its answer looked at as the Security tab would.
- Any other request isn't sent for itself (a GET's [response tag](template-tags.md) can still ask for it). It gets what its last response showed, or a note that it has none yet: send it once first.
- An event stream isn't sent.

### Which hosts it may send to

Before a run, the dialog lists the hosts its requests go to. Tick the ones you're allowed to test: none is ticked for you, and nothing is sent to a host that isn't, wherever a redirect, a token request or a script leads. Add another by name, `*.example.com` for a domain's subdomains, or `localhost:3000` for a port that isn't the usual one. The list, and the wait between requests beside it, are kept for the collection on this computer. They aren't exported or synced.

### A run

The dialog says how many requests it may send before it starts (129 for each GET and HEAD at most, with the usual [rate limit burst](#the-rate-limit-burst), which the dialog can change), and its Run button is the go-ahead. **As another user** and **With less privilege** work as they do for one request. Closing the dialog, or **Stop**, ends the run where it is.

Each request is listed with what was found; its name opens it. The rules the collection ignores are left out.

For a design document, the requests are also compared with its spec, which sends nothing:

- A request the spec doesn't describe (its path, or its method on that path) is a finding, under API9 Improper Inventory Management. An endpoint that isn't in the spec isn't reviewed or linted with the rest; add it, or retire it if it's left over.
- The spec's operations that no request covers are listed under the results. The checks didn't reach those.

A request is matched to an operation by its method and path. Variables in the URL stand for anything, the spec's servers (or `basePath`) may come before the path, and so may a prefix the spec doesn't name, such as a gateway's.

A finished run saves as:

| Format | For |
| --- | --- |
| HTML | opening in a browser or attaching to a ticket: the same as the Markdown report, as one page that stands alone |
| Markdown | reading and passing on: the findings most severe first, what each means, and every request with its tests |
| JSON | the run as it is |
| SARIF | tools that take code scanning results. An API has no file to point at, so each result is located at its request |

A report names where a credential was, never the credential, and shows URLs without their query's values.

## Who may make which request

The **Access** tab of Security Checks is an access matrix: every request against every user, with who should be let in, and who was.

It needs [test users](test-users.md): environments marked as a user, each with a role such as `Admin` or `Customer`. Each is a column, and so is **Signed out**, which sends the request with its credentials, cookies and client certificate taken out. So is any header or query parameter that a plugin adds or changes, but for ones like `Accept`, `Content-Type` and `User-Agent`. An answer names what was taken out of its request.

### Saying what's expected

Select a cell and choose **Allowed**, **Refused** or **Not set**, or press `A`, `R` or `N`. Select a request's name, a user's heading or the corner to set a whole row, a whole column or everything at once. The arrow keys, `Home`, `End`, `Page Up` and `Page Down` move around the grid.

- What's expected is kept in the request, by role. Two users of one role are held to the same.
- It's in exports, and with Git Sync, Folder Sync or a team server everyone shares it. A request with nothing set is saved as it always was.
- A request marked as [only for some API users](#marking-what-only-some-users-may-call) is expected to be refused when signed out, until you set that cell yourself.
- Roles that have marks and no test user are named above the grid. They aren't tested.

If your API answers 200 and says no in the body, write what it says in **Text that means refused**, such as `not authorized`. It applies to the whole collection.

### What a run does

**Run the Matrix** sends each GET and HEAD once as each user and once signed out, plus a check of each user before and after. It says the most it may send, and asks which hosts it may send to, as the checks do. A POST, PUT, PATCH or DELETE in the grid is never sent for itself. But a GET whose [response tag](template-tags.md) asks for another request to be sent sends that one too, whatever its method, once for each time the GET is sent. The dialog lists those that aren't a GET or HEAD before you start: leave them out, or run it where they do no harm. Redirects aren't followed: where one leads is a different request.

In the app, sign each user in first, in Manage Environments: a run doesn't do that for you. It works on a copy of each user's own cookies. The run keeps no response in the history. Requests that a template tag sends, tokens, and variables a script saves are stored, as they are for a normal send.

### What the answers mean

| Answer | Counts as |
| --- | --- |
| 2xx | allowed, unless its body has the text that means refused |
| 401, 403 | refused |
| 404 | refused, when another user got a 2xx from the same URL in this run; unclear otherwise |
| A redirect, any other error, no answer | unclear |

Each cell then says one of these, with the reason:

- **As expected** or **Not as expected**. Mismatches come first after a run.
- **Unclear**: the answer doesn't settle it.
- **Not tested**: the request is never sent, the user couldn't be shown to be signed in, or it went with no credentials, or with the same ones as another role.
- With nothing expected, what came back.

A refusal means little if the user wasn't signed in, since everyone is refused then. So each user is proven first, by the check request chosen for it: a request that answers 2xx as that user, before and after the rest, and doesn't when signed out. A user with no check request gets the first GET it's allowed to make that turns out to be refused when signed out. The refusal when signed out has to be a 401, a 403, a redirect or the text that means refused. With neither, its refusals are unclear. A user whose check fails isn't tested, and the results say why. Being let in where Refused was expected is always a mismatch.

A refusal also has to be of a request that had the user's login. Nothing says which part of the check request that is, so a refused request needs all of it:

- The same token, key or password in the headers and URL, and the user's own values, such as a tenant's header.
- No other login beside it that the check didn't have, such as an API key: the API may have gone by that one, and it may be out of date. A key that everyone sends, and that stays when signed out, is fine.
- Every cookie the check had, from the same domain and path. Its value may have changed since.
- The same host, or one that let the user in with that login in this run.
- With OAuth, a request can have a token of its own. It may have expired, so only a 403 counts there.

Otherwise the cell is unclear, and says so. Two roles that were sent as one user, with one token, one session or one app's client credentials, aren't tested in any request. That includes a login that everyone shares, such as a staging site's Basic auth in front of the users' own sessions.

When signed out, a user's own values go as well as the login, a tenant's header for one. A refusal may then be for want of the tenant, so that cell is unclear, and a user with no check request isn't proven by it. A check request you choose is taken at its word: choose one that needs the login, not just the tenant.

Some things can't be told. If your API gives a signed out caller a session cookie too, two roles that share one session look like two users as soon as any other cookie differs, a load balancer's for one. Sign each user in by itself.

The run stops after five answers in a row that are a 429 or a server error.

`Enter` on a cell, or **Compare the Answers**, shows two users' answers to that request side by side. They're in memory until the dialog closes, up to 64 KB of each body and 32 MB in all.

Changing what's expected after a run holds it against the same answers, without sending anything again. The results save as HTML, Markdown or JSON, with no body and no credential in them.

A matrix that holds shows that these users were answered as expected this once. It doesn't try one user's ids as another: **As another user**, in the checks, does that.

## In CI

[`insomnium-server security`](../packages/insomnium-server/README.md#security-checks-in-ci) is the same run without the app, for a pipeline: it exits 1 when it finds something as severe as `--fail-on`, and writes the same reports. With `--baseline`, an earlier run's report, it fails on new findings alone and lists the rest as known. A finding it had is listed as no longer found only when this run looked for it; the others are listed as not checked. With nobody to ask, the go-ahead is on its command line: `--i-may-test-this-api`.

With `--matrix` it runs the [access matrix](#who-may-make-which-request) instead, and exits 1 when anyone was let in, or kept out, who shouldn't be.

## Ignoring a rule

Not every finding is a problem for every API: one that no browser calls has little use for `nosniff`, and a public one answers the same to everyone. **Ignore**, beside a finding, stops that rule's findings being shown in the collection, for every request in it. They no longer count on the tab.

The rules a collection ignores are listed at the bottom of the tab, each with **Show Again**. The list is the collection's own: it's in an export, and with Git Sync or a team server everyone working on the collection ignores the same rules. `insomnium-server security` leaves them out too, and says which they are before it starts.

An ignored test still runs and is still listed with what came back; only its finding is left out.

## From an AI agent

The MCP tool `audit_response` gives the same findings for a response, by its id or as a request's most recent.

`audit_response` and `run_security_tests` leave out the rules the collection ignores, and name them in `ignoredRules`.

`run_security_checks` runs them over a workspace or folder. `run_security_tests` runs the security tests on a request, and takes `otherEnvironmentId` for the other user. The app asks you to allow each run, with **Don't Run** the default. The headless server doesn't have it, having nobody to ask.
