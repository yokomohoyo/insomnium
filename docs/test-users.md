# Test users

To see what each of an API's users may do, you send the same requests as one user and then another. A **test user** is an environment that stands for one of them: requests sent with it have cookies and OAuth 2 tokens of their own, so being signed in as one doesn't sign you out as another.

An environment that isn't marked works as it always has: they all share the collection's cookies.

## Marking an environment

1. In **Manage Environments**, make a sub environment for each user, with what tells them apart as its variables: a user name, a password, an API key.
2. Press **Test User** beside its name, and give it a **role**: what the user is to the API, such as `Admin` or `Customer`. Two users can have the same role.
3. Choose its **sign-in request**, if a request of the collection signs a user in. Any method will do.
4. Choose a **check request**, if you like: a GET or HEAD that only works when signed in, such as `/me`. It's how a run tells a user who was refused from one who was no longer signed in. **As another user** and **With less privilege** in the [security tests](security-checks.md) go by it too.

The role and the two requests are the collection's, so they go along in exports, Git and folder sync. The cookies don't: they stay on this computer, and they aren't in an export or in a copy of the environment or the collection.

Changing the role, or pressing **No Longer a Test User**, deletes the user's cookies, and its OAuth 2 tokens, sign-in window session and the responses its tags read aren't used any more: whoever the environment is next signs in anew. You're asked first. A role that Git, folder sync or a team server changes does the same on this computer, the next time the user is used. If requests have an expectation for the old role, you can move them to the new one.

## Signing in

**Sign In**, in the same dialog, shows the request it will send and the hosts it goes to. It starts from no cookies, sends the request with that environment and its scripts, and keeps the cookies that come back for that user alone. If no answer comes, the cookies the user had stay.

You can also sign in by hand: choose the environment and send the request. **Cookies** shows the jar of the environment that was active when you opened it, and names the test user when it's one's.

**A token saved by a script.** A sign-in request's script may save a token to the environment. Its value is then stored with the collection, and goes where the collection goes. Mark the variable as secret first and it stays on this computer, encrypted.

OAuth 2 tokens are kept for each test user, and so is the sign-in window's session. Response tags, such as `{% response 'body', 'req_…', '$.token' %}`, read the last response that user got, not another user's.

## Hosts this may test

**Security Tests**, **Security Checks**, **Fuzz**, the access matrix and **Sign In** ask which hosts they may send to. They list the hosts the requests go to, with each user's environment, and nothing is ticked for you: tick those you're allowed to test. What you ticked is remembered for the collection, on this computer.

You can add a host as well:

| Entry | Covers |
| --- | --- |
| `api.example.com` | that host, on the usual port (80 for http, 443 for https) |
| `localhost:3000` | that host on that port |
| `*.example.com` | its subdomains on the usual port, but not `example.com` itself |

`*` alone isn't taken. A cloud's metadata address has to be written out: a wildcard doesn't cover it.

A run sends nothing to any other host. That holds for the request, also when a script changed its URL, each redirect, requests that response tags send again, OAuth 2 token requests, and what plugins send through Insomnium. One that leads elsewhere fails, and says which host it was. So does an address whose host can be read in more than one way, or an international host name sent without URL encoding: write that one in its `xn--` form. Your ordinary sends aren't limited.

The hosts are worked out without sending anything, so some can't be known: a script may choose one, or a request may take its URL from a response. Such a request is named, and is only sent if its host is ticked.

A response tag can send the request it reads from. When that one isn't a GET or HEAD, it's listed too, with its method and address, as it may change something each time.

**Milliseconds between requests** waits between one request and the next, to go easy on the server. The rate limit burst has no wait.

### What isn't covered

- The browser window of an OAuth 2 sign-in, which goes where the provider's page goes.
- A plugin that uses the network by itself, rather than through Insomnium.
- Google's own token hosts, for a request signed with a Google service account.

## From an MCP client

- `list_environments` gives each test user's role.
- The cookie tools work on the jar of the active environment, or of the one given, and say so when it's a test user's. `clear_cookies` on the collection's cookies leaves the users' alone.
- The app's question before a security run or a fuzz names every host it goes to, and the requests that response tags send which may change something, and a yes is for those alone. When a host can't be worked out, or there are more than twelve, nothing is sent.
- Marking a test user and signing one in are done in the app.
