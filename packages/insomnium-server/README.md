# insomnium-server

Insomnium's MCP tools without the app. It loads a collection and lets AI clients (Claude Code and other MCP clients) list its requests and send them, over MCP's Streamable HTTP transport. Run it in a container next to the APIs an agent should test: inside a cluster, a VPC, or a staging network the agent can't reach directly. It also runs a collection's requests and their assertions in CI: see [Run a collection in CI](#run-a-collection-in-ci). And it can host a team's collections on its own network, for Git Sync: see [Share collections with a team](#share-collections-with-a-team).

It reads and sends; it can't change the collection, its environments or auth.

## Run it

Each release publishes the image, tagged with its version and `latest`:

```sh
docker pull ghcr.io/yokomohoyo/insomnium-server:latest
```

Or build it from the repository root:

```sh
docker build -f packages/insomnium-server/Dockerfile -t insomnium-server .
```

Export a collection from Insomnium (or use an Insomnia v4/v5 export, or a Postman collection), and run:

```sh
TOKEN="$(openssl rand -base64 32)"
docker run -p 8080:8080 \
  -v "$PWD/collection.yaml:/data/collection.yaml:ro" \
  -e INSOMNIUM_MCP_TOKEN="$TOKEN" \
  -e INSOMNIUM_ALLOWED_HOSTS="api.internal.example.com,*.staging.example.com" \
  -e INSOMNIUM_VAR_apiKey="$API_KEY" \
  ghcr.io/yokomohoyo/insomnium-server --collection /data/collection.yaml --env staging
```

The container runs as the `node` user (uid 1000), so the collection file has to be readable by it.

The file can be in any format the app imports. An OpenAPI or Swagger file has a request for each operation. What a file has that isn't imported, such as a mock server or a script that won't run, is listed on stderr as the server starts: `[import] <file>: not imported: …`.

Then point an MCP client at `http://<host>:8080/mcp` with the header `Authorization: Bearer $TOKEN`. For Claude Code:

```sh
claude mcp add --transport http insomnium http://localhost:8080/mcp --header "Authorization: Bearer $TOKEN"
```

## Serve a Git Sync repository

Instead of an export, give the repository a collection is synced to with Git Sync, and the server keeps up with it: every `--pull-interval` (5 minutes by default) it fetches what was pushed and applies it. Requests and folders that were added or changed are written, ones deleted upstream go, and the rest keep the responses they've had. It only ever reads the repository.

```sh
docker run -p 8080:8080 \
  -e INSOMNIUM_MCP_TOKEN="$TOKEN" \
  -e INSOMNIUM_ALLOWED_HOSTS="api.internal.example.com" \
  -e INSOMNIUM_GIT_TOKEN="$GITHUB_TOKEN" \
  ghcr.io/yokomohoyo/insomnium-server --repo https://github.com/acme/api-collection.git --branch main --env staging
```

`--repo` takes:

- **An http(s) URL**, which the server clones. For a private repository, set `INSOMNIUM_GIT_TOKEN` to a token that can read it (a GitHub fine-grained token with read-only Contents, say), and `INSOMNIUM_GIT_USERNAME` if the host needs a particular username. SSH remotes can't be cloned; mount a checkout instead.
- **A directory** with a checkout of the repository, kept current by something else: a mounted volume, a sidecar that pulls, a CI checkout. The server reads it again every `--pull-interval`: its own folders and regular files, not links, and no file over 10 MB.

The repository's `.insomnium` folder (or `.insomnia`, from Insomnia) is read the way the app reads a clone, so it holds one workspace. `INSOMNIUM_VAR_*` values apply over the repository's environment after every update. `run`, `load` and `mock` take `--repo` too, and read the repository once.

## Options

| | |
|---|---|
| `--collection <file>` | A collection to load; repeat for more. |
| `--repo <url or directory>` | A Git Sync repository to serve (see above); repeat for more. |
| `--branch <name>` | The branch of the repositories to clone; the remote's default otherwise. |
| `--pull-interval <seconds>` | How often to update the repositories (`INSOMNIUM_PULL_INTERVAL`, default 300, at most 2147483); 0 for never. |
| `--env <name>` | The sub environment to send with. |
| `--host`, `--port` | Where to listen (`INSOMNIUM_HOST`, `INSOMNIUM_PORT`; the image uses `0.0.0.0:8080`). |
| `INSOMNIUM_MCP_TOKEN` | **Required**, 32+ characters. Clients send it as a bearer token. |
| `INSOMNIUM_ALLOWED_HOSTS` | **Required**. Comma-separated hosts requests may go to: `api.example.com`, `*.example.com` (subdomains), `10.0.0.5`, or `*` for any. |
| `INSOMNIUM_VAR_<name>` | Sets `<name>` in the chosen environment, or without one in the base and active environments, so secrets come from the deployment rather than the collection file. |
| `INSOMNIUM_VALIDATE_SSL` | `false` to skip certificate validation. |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | The proxy to send through, read as curl reads them. gRPC can only use an `http://` proxy. |
| `INSOMNIUM_ALLOWED_ENV` | Comma-separated environment variables that collections may read with `{% env 'NAME' %}`: names, or prefixes ending in `*`. None by default, so a collection can't read the container's environment unless you allow it. |
| `INSOMNIUM_ALLOWED_SECRETS` | The secret-manager secrets the [secret tags](../../docs/template-tags.md#secrets-from-a-secret-manager) may read, such as `vault:secret/data/app` or `aws:prod/*`. None by default. |
| `INSOMNIUM_GIT_TOKEN`, `INSOMNIUM_GIT_USERNAME` | A token for cloning private repositories (sent as the password, over https only), and the username to send with it. |
| `INSOMNIUM_GIT_TOKEN_HOST` | The host the token is for (`github.com`); it goes to no other. Needed when the repositories are on several hosts. |
| `INSOMNIUM_TLS_CERT`, `INSOMNIUM_TLS_KEY` | PEM files for the server to serve HTTPS itself, without a reverse proxy: the certificate (with its chain) and its private key. Set both or neither. A renewed certificate is picked up within a minute, with no restart. |

`GET /health` answers without a token, for health checks.

## What it allows

The server can reach whatever its network can, so it only sends where you say:

- Requests, and gRPC calls and reflection, go only to `INSOMNIUM_ALLOWED_HOSTS`, over http, https or gRPC. Unix sockets and other schemes are refused.
- Cloud metadata addresses (169.254.0.0/16, `fe80::/10`, `metadata.google.internal`) are refused even with `*`, unless listed by name.
- Redirects aren't followed.
- The `file` template tag is off, so a template can't read the container's files into a request.
- The `env` template tag reads only the variables `INSOMNIUM_ALLOWED_ENV` names.
- Only the tools that read and send are offered: listing and reading workspaces, requests, responses, environments and auth, choosing the active environment, sending HTTP and gRPC requests, and running a folder's requests or a flow.

Keep the token secret and serve it over TLS when it leaves a private network: from a reverse proxy or ingress, or from the server itself with `INSOMNIUM_TLS_CERT` and `INSOMNIUM_TLS_KEY`.

## Run a collection in CI

`run` is the collection runner. It sends a collection's HTTP requests in order, as Send does in the app, and checks each request's assertions (the Assertions tab). It exits 1 when a request can't be sent or an assertion fails, and 2 when the run can't start. Responses are kept while it runs, so cookies and `{% response %}` tags chain from one request to the next. They're written to a temporary folder that goes when the command ends, or to `INSOMNIA_DATA_PATH` if you set it, which is left as it is. The reports mask the credentials in a URL: a password, or a query parameter such as `api_key`.

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work \
  -e INSOMNIUM_VAR_apiKey="$API_KEY" \
  ghcr.io/yokomohoyo/insomnium-server run --collection api.yaml --env staging --junit report.xml
```

```text
[run] Pet Store: 3 requests
  ✓ Pets / List pets  GET 200 OK  41 ms
      ✓ Status code equals 200
  ✗ Pets / Get pet  GET 200 OK  12 ms
      ✗ JSON path $.name equals Tom: got "Tim"
  ✓ Health  GET 204 No Content  3 ms

3 requests, 1 failed · 2 assertions, 1 failed · 0.1 s
```

`--user` lets the container write the report into your directory; without a report it can be left out.

| | |
|---|---|
| `--collection <file>` | A collection to run, in any format Import takes; repeat for more. |
| `--repo <url or directory>`, `--branch <name>` | A Git Sync repository to run, [as serve takes it](#serve-a-git-sync-repository). |
| `--folder <name>` | Only that folder's requests: its name, or its path (`Users/Admin`) when the name isn't unique. |
| `--env <name>` | The sub environment to send with. |
| `--data <file>` | A CSV file with a header row, or a JSON array of objects: one row of variables per iteration, over the environment's. |
| `--iterations <n>` | How many times to run the requests. Defaults to 1, or once per data row; rows repeat when there are fewer. |
| `--delay <ms>` | Wait between requests. |
| `--bail` | Stop at the first request that fails. |
| `--junit <file>` | Write a JUnit XML report: a suite per request, a case per assertion. |
| `--json <file>` | Write the results as JSON, with each send's phases and each request's numbers over the run. |
| `--html <file>` | Write an HTML report: each request's percentiles, cold start, size and where its time goes, then the failures. One page, no scripts. |
| `--csv <file>` | Write a row per request sent: status, time, phases (DNS, connect, TLS, wait, download), size and failures. |
| `--baseline <file>` | Compare with an earlier run's `--json` report: print what got slower or faster, add the comparison to the JSON and HTML reports, and exit 1 when a request's p95 grew by more than `--max-slowdown` allows. Sends that got no answer have no time to compare, unless they timed out. Requests match by id, then by name. |
| `--max-slowdown <percent>` | How much a request's p95 may grow over the baseline's (default 20). Changes of 5 ms or less don't count, so fast requests don't fail on noise. |

`INSOMNIUM_VAR_<name>`, `INSOMNIUM_VALIDATE_SSL`, `INSOMNIUM_ALLOWED_ENV` and the proxy variables work as they do for the server. `INSOMNIUM_ALLOWED_HOSTS` is optional here: a run sends to any host by default, but still refuses cloud metadata addresses unless they're listed. The `file` template tag is off here too.

## Security checks in CI

`security` is the app's [Security Checks](../../docs/security-checks.md#a-whole-collection) for a pipeline, by the OWASP API Security Top 10. It tests each GET and HEAD in the collection (sent again up to 129 times, changed a little each time; 100 of those are in a row, looking for a rate limit) and looks at their answers. Any other request is never sent. Nothing sent is kept.

The app asks before it sends anything. A pipeline has nobody to ask, so the go-ahead is on the command line, every time: `--i-may-test-this-api`. It has no default, no other spelling, and isn't read from the environment or a collection.

`INSOMNIUM_ALLOWED_HOSTS` narrows where it may send, as it does for `run`; without it, any host is allowed.

Run it only against an API you're allowed to test.

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work \
  -e INSOMNIUM_VAR_apiKey="$API_KEY" \
  ghcr.io/yokomohoyo/insomnium-server security --collection api.yaml --env staging \
  --i-may-test-this-api --sarif security.sarif
```

```text
[security] Shop: 3 requests, sending to any host
  ✗ Orders / List orders  GET https://staging.example.com/orders?status=…
      HIGH   It accepts an unsigned token (the request's Authorization header)  [token-unsigned]
      LOW    No sign of a rate limit (100 requests in a row)  [rate-limit]
  ✓ Orders / Get order  GET https://staging.example.com/orders/7
  - Orders / Create order  POST https://staging.example.com/orders
      A POST isn't sent again, and it has no response to look at: send it first.

3 requests, 2 tested · 1 high, 1 low · 216 sent
Failed: a finding is high or worse (--fail-on high)
```

When the collection is one design document, its requests are also compared with its spec: a request the spec doesn't describe is a low finding (`not-in-spec`), and the operations no request covers are listed before the summary.

It exits 1 when a finding is as severe as `--fail-on`, or when a request that should have been tested couldn't be (a host that isn't allowed, a script that failed, an API that is down or answers with anything but a success, as it does to an expired token); 2 when it can't start; 0 otherwise.

| Option | |
| --- | --- |
| `--folder` | only the requests in this folder, by name or path |
| `--env` | the sub environment to send with, by name |
| `--as` | a sub environment holding another user's credentials: each request is also sent once as them |
| `--as-lower` | for requests only some users may make: a sub environment whose user may not. Anything but a refusal is a finding. Tried on the requests the collection marks as only for some API users (shown as `(some users only)`); when it marks none, on every request, so use it with `--folder` |
| `--rate-limit-requests` | how many times in a row a request is sent, looking for a rate limit: 100 by default, 1000 at most. A limit above this number doesn't show, so set it past the limit you expect; `0` leaves that test out |
| `--fail-on` | the least severe finding that fails the run: `high` (the default), `medium`, `low`, `info`, or `none` |
| `--ignore` | rules to leave out, by id, comma-separated, on top of those the collection itself ignores (named at the start of the output). The ids are the bracketed names in the output |
| `--baseline` | an earlier run's JSON report. Findings it has are known: still listed, and they don't fail the run |
| `--markdown`, `--html`, `--json`, `--sarif` | write a report to this file |
| `--matrix` | run [the access matrix](#the-access-matrix) instead |

### Failing on new findings only

An API that already has findings would fail every run. A baseline lets the pipeline accept what's there and fail on what's new:

1. Run once with `--json security-baseline.json`, and keep that file with the collection.
2. From then on, pass `--baseline security-baseline.json`.

A finding the baseline has is marked `known` and doesn't count towards `--fail-on`. One it doesn't have is new, and does. What the baseline has that the run looked for and no longer finds is listed too, so you can see what was fixed.

The rest of the baseline is listed as not checked this time, since it may still be there. That's a finding whose:

- test was skipped or unclear, or only got a refusal with nothing to show that the user was signed in
- request isn't in this run, has another name or place now, or got no successful answer
- rule is ignored, or is called something else in this version

These don't fail the run, and they aren't in the report it writes with `--json`. Check them before you use that report as the new baseline.

```text
  ✗ Orders / List orders  GET https://staging.example.com/orders?status=…
      HIGH   It accepts an unsigned token (the request's Authorization header)  [token-unsigned]  known
      HIGH   CORS trusts whichever site asks, with credentials  [cors-any-origin]

3 requests, 2 tested · 2 high · 216 sent
Against the baseline: 1 new, 1 known, 1 no longer found, 1 not checked this time
  No longer found:
  - Orders / Get order: No sign of a rate limit (100 requests in a row)  [rate-limit]
  Not checked this time, so they may still be there:
  - Orders / Get order: Another user gets the same answer  [other-user]
Failed: a new finding is high or worse (--fail-on high)
```

A finding is the baseline's when it's the same rule on the same request, and no more severe than it was then: one that got worse counts as new. (A baseline written without severities takes a finding of any.) A request is the same one when its method, its name and the folders it's in are, so the findings of a request that is renamed or moved count as new. To accept the run's findings as the new baseline, write the report again with `--json` and commit it: a run with `--baseline` and `--json` writes a report that is itself a baseline. The Markdown report marks each finding new or known, and SARIF results carry `baselineState`.

A baseline that can't be read stops the run (exit 2).

With several collections, each uses its own environment of that name; one that has none isn't tried as the other user. `--as` and `--as-lower` take their credentials from the collection: a sub environment whose values can come from `{% env 'NAME' %}` (allowed with `INSOMNIUM_ALLOWED_ENV`). `INSOMNIUM_VAR_<name>` sets a variable in the environment chosen with `--env` only.

### The access matrix

`--matrix` compares [who may make which request](../../docs/security-checks.md#who-may-make-which-request) in place of the checks. It sends each GET and HEAD once as each of the collection's test users and once signed out, and holds the answers against what each request says is allowed or refused. Set the test users and what's expected in the app; both are in the collection's file. The go-ahead is the same. A request with any other method isn't sent for itself, but a GET whose response tag asks for another request sends that one, whatever its method: the run names those before it starts.

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work \
  -e INSOMNIUM_USER_ADMIN_VAR_password="$ADMIN_PASSWORD" \
  -e INSOMNIUM_USER_CUSTOMER_VAR_password="$CUSTOMER_PASSWORD" \
  -e INSOMNIUM_ALLOWED_HOSTS=staging.example.com \
  ghcr.io/yokomohoyo/insomnium-server security --matrix --collection api.yaml \
  --i-may-test-this-api --html access.html
```

A test user that has a sign-in request is signed in with it first, whatever its method, and starts with no cookies. The run says when one has none.

`INSOMNIUM_USER_<ROLE>_VAR_<name>` sets a variable for the users of one role, such as a password that isn't kept in the collection. The role is in upper case, with `_` for anything but a letter or a digit: `Read-only` is `READ_ONLY`. One that no role takes, or two do, stops the run. `INSOMNIUM_VAR_<name>` sets one for every user whose own environment doesn't set it.

It exits:

- 1 when an answer isn't what was expected, when something expected couldn't be settled (unclear, or not tested), when a user couldn't be tested, when no test user has a role that something is expected of, or when the run stopped early
- 2 when it can't start, or has nothing to test: no test users, or nothing expected of any request it sends
- 0 when every expectation held

`--folder`, `--markdown`, `--html` and `--json` work as they do for the checks. The reports have no bodies and no credentials. `--env`, `--as`, `--as-lower`, `--rate-limit-requests`, `--fail-on`, `--ignore`, `--baseline` and `--sarif` don't go with it.

## Fuzz a request in CI

`fuzz` is the app's [Fuzz](../../docs/fuzzing.md) for a pipeline. It sends one request once as it is, then once for each attempt with one value swapped for a payload, and compares every answer with the first. Nothing sent is kept.

A pipeline has nobody to ask, so the go-aheads are on the command line, every time:

- `--i-may-test-this-api`, as for `security`.
- `--i-may-change-data` as well, for a request that isn't a GET or HEAD: it changes data once for every attempt the server accepts.

```sh
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work \
  -e INSOMNIUM_VAR_apiKey="$API_KEY" \
  ghcr.io/yokomohoyo/insomnium-server fuzz --collection api.yaml --env staging \
  --request "Orders/List orders" --lists sql,types --i-may-test-this-api --csv fuzz.csv
```

```text
[fuzz] Orders / List orders: GET https://staging.example.com/orders?status=open
[fuzz] 24 attempts, sending to any host
[fuzz] positions: Query: status
[fuzz] payloads: SQL, Odd values
  ✗    1  Query: status  ←  '
        500, 71 B, 3 ms: The server failed; The answer shows a database error

24 attempts · 1 worth a look · 25 sent
Failed: 1 attempt stood out
```

Only the attempts that stood out, or couldn't be sent, are printed; `--csv` and `--json` have them all. It exits 1 when an attempt stood out or couldn't be sent, 2 when it can't start, 0 otherwise.

| Option | |
| --- | --- |
| `--request` | the request to fuzz: its name, or a path like `Users/Create user` |
| `--env` | the sub environment to send with, by name |
| `--positions` | where the payloads go, comma-separated: labels as the output names them (`Query: status`), or `all`. The likely ones when left out: the query, the body, and the parts of the path that look like ids |
| `--lists` | payload lists, comma-separated: `sql`, `nosql`, `traversal`, `script`, `commands`, `ids`, `types`, `fields` |
| `--payloads` | a file of your own payloads, one a line |
| `--mode` | how the payloads are spread over the positions: `one` (the default) at a time, `together` in every position at once, or `combinations` of payloads over the positions |
| `--delay` | milliseconds to wait between attempts |
| `--no-fail` | exit 0 even when attempts stood out |
| `--csv`, `--json` | write the attempts to this file |

The request's scripts and assertions run for every attempt, and one that fails marks the attempt: that's how a pipeline says what counts for its own API. See [With the request's scripts](../../docs/fuzzing.md#with-the-requests-scripts).

## Load test a collection

`load` load tests a collection's HTTP requests: each virtual user sends them in order, again and again, until the time is up, as the app's runner does in **Load test** mode. It prints the latency percentiles, throughput and failures, and exits 1 when a threshold is broken (2 when the test can't start). A request fails when it can't be sent, answers 400 or above (unless it has its own status assertion, as a test of a 404 does), or fails an assertion. Responses aren't kept.

```sh
docker run --rm -e INSOMNIUM_VAR_apiKey="$API_KEY" -v "$PWD:/work" -w /work \
  ghcr.io/yokomohoyo/insomnium-server load --collection api.yaml --env staging \
  --users 20 --duration 1m --ramp-up 10s --max-p95 300 --max-errors 1
```

```text
Request      Sent   Failed      Mean       p50       p90       p95       p99       Max
List pets    4212        0   41.2 ms     38 ms     55 ms     63 ms     91 ms    240 ms
Get pet      4207        3   12.9 ms     11 ms     18 ms     22 ms     40 ms    185 ms
All          8419        3     27 ms     19 ms     49 ms     56 ms     82 ms    240 ms

8419 requests in 60.0 s from 20 users · 140.3/s · 3 failed (0.04%)
Status codes: 200 × 8416, 503 × 3
  ✗ 3 × HTTP 503
```

| | |
|---|---|
| `--collection <file>` | A collection to load test, in any format Import takes; repeat for more. |
| `--repo <url or directory>`, `--branch <name>` | A Git Sync repository to load test, [as serve takes it](#serve-a-git-sync-repository). |
| `--folder <name>` | Only that folder's requests: its name, or its path. |
| `--env <name>` | The sub environment to send with. |
| `--users <n>` | Virtual users, 1 to 100 (default 5). |
| `--duration <time>` | How long: `30s`, `2m`, `500ms` (default 30s, at most 60m). |
| `--ramp-up <time>` | Start the users one after another over this long. |
| `--think-time <time>` | Each user's wait after each request. |
| `--max-p95 <ms>` | Fail when the 95th percentile latency is over this. |
| `--max-p99 <ms>` | Fail when the 99th percentile latency is over this. |
| `--max-errors <percent>` | Fail when more than this percentage of requests fail, such as `1` or `0.5`. |
| `--json <file>` | Write the results as JSON, with each second, the thresholds and which held. |
| `--html <file>` | Write an HTML report: the thresholds, a chart of each second's requests, failures and latency, and each request's percentiles and phases. One page, no scripts. |
| `--csv <file>` | Write each second as CSV: users, requests, failures, p50 and p95. |

The environment variables work as they do for `run`. Ctrl+C stops the test early and still prints the results. Load test only APIs you're allowed to.

## Mock a collection

`mock` answers as a collection's requests would, with their examples (saved responses), for a front end or tests to call instead of the real API. See the [mock server docs](../../docs/mock-server.md) for how it matches.

```sh
docker run --rm -p 4040:4040 -v "$PWD:/work" -w /work \
  ghcr.io/yokomohoyo/insomnium-server mock --collection api.yaml --host 0.0.0.0
```

| | |
|---|---|
| `--collection <file>` | A collection to answer for, in any format Import takes; repeat for more. |
| `--repo <url or directory>`, `--branch <name>` | A Git Sync repository to answer for, [as serve takes it](#serve-a-git-sync-repository). |
| `--port <n>` | The port (`INSOMNIUM_MOCK_PORT`; default 4040). |
| `--host <address>` | The address to listen on (`INSOMNIUM_MOCK_HOST`; default 127.0.0.1, so use 0.0.0.0 in a container). |

## Share collections with a team

`team` turns the image into a server a team runs on its own network, on a NAS (a Synology, say) or any machine with Docker, to share collections through Git Sync. It keeps each collection as a Git repository, with accounts, a role for each person on each collection, and a log of who did what. Nothing leaves your network.

For a walk-through, with Docker Compose and HTTPS, single sign-on, backups, troubleshooting and a diagram of how it fits together, see [docs/team-server.md](../../docs/team-server.md).

```sh
docker run -d --name insomnium-team --restart unless-stopped \
  -p 8080:8080 \
  -v /volume1/docker/insomnium-team:/data \
  -e INSOMNIUM_TEAM_ADMIN=kim \
  ghcr.io/yokomohoyo/insomnium-server team
cat /volume1/docker/insomnium-team/first-admin-password   # the admin's password, made on the first start
```

The folder on `/data` keeps everything: the accounts (`team.sqlite`) and the repositories (`repos/`). Back it up. The container runs as uid 1000, so the folder has to be writable by it (`chown 1000 …`, or on a Synology, give the folder's permissions to everyone, or run the container with `--user` set to your account's uid). The admin's password is in `first-admin-password` in that folder, readable only by the server's user, not in the log; the file goes once the password is changed. Or set `INSOMNIUM_TEAM_ADMIN_PASSWORD` to choose it, and remove it from the container's environment after the first start.

**Serve it over HTTPS.** Every Git and API call carries a password or token, so don't expose the plain HTTP port beyond a network you trust. On a Synology, add a reverse proxy rule in Control Panel → Login Portal → Advanced (https on, say, 8443, to localhost:8080), and set `INSOMNIUM_TEAM_URL=https://nas.example.com:8443` so the clone URLs it gives out are the HTTPS ones. Set `INSOMNIUM_TEAM_TRUSTED_PROXIES` to the proxy's address (`127.0.0.1`, or the container network's gateway, such as `172.17.0.1`), so the server tells members apart by their own addresses. Or, with a certificate of your own, mount it and set `INSOMNIUM_TLS_CERT` and `INSOMNIUM_TLS_KEY`: the server then speaks HTTPS on its port, with no proxy.

**In Insomnium,** open the **Team Server** tab in Git Clone, or in a workspace's Git Settings. Sign in with the server's address, your user name and your password (or **Sign In with SSO**, below). Insomnium makes an access token for that computer and keeps only that. Then pick a collection to clone, or one to sync the workspace to.

By hand, or with git on the command line: make a token (`POST /api/tokens`, below, or an admin runs `docker exec insomnium-team node /app/dist/index.js team token <name> laptop`). Then use the collection's clone URL, `https://nas.example.com:8443/git/<slug>.git`, with your user name and the token as the password.

**Single sign-on.** To sign in through your identity provider with OpenID Connect (Authentik, Keycloak, Authelia, Entra ID, Google, Okta…), register the team server there as a confidential client (one with a secret). Give it the redirect URL `<your server's URL>/auth/oidc/callback`, such as `https://nas.example.com:8443/auth/oidc/callback`, and set:

| | |
|---|---|
| `INSOMNIUM_TEAM_OIDC_ISSUER` | The provider's issuer URL: its `/.well-known/openid-configuration` is read from there. |
| `INSOMNIUM_TEAM_OIDC_CLIENT_ID`, `INSOMNIUM_TEAM_OIDC_CLIENT_SECRET` | The client's id and secret. |
| `INSOMNIUM_TEAM_OIDC_USERNAME_CLAIM` | The claim that names someone's account on their first sign-in: `preferred_username` by default, or `email` (verified addresses only; the part before the @). A first sign-in never claims an admin's account. |
| `INSOMNIUM_TEAM_OIDC_EMAIL_DOMAINS` | With the `email` claim, and needed for it: the domains whose addresses may sign in, comma-separated, such as `example.com`. |
| `INSOMNIUM_TEAM_OIDC_CREATE_USERS` | `true` makes an account for someone who has none. Otherwise an admin adds the account first, and the sign-in claims it. |
| `INSOMNIUM_TEAM_OIDC_NAME` | The provider's name, as the server reports it. |

Step by step, with a Synology NAS's SSO Server and others: [Team server single sign-on](../../docs/team-server-sso.md).

Set `INSOMNIUM_TEAM_URL` too, so the redirect URL is the one you registered. The server uses the authorization code flow with PKCE, and checks the ID token's signature against the provider's keys, plus its issuer, audience, expiry and nonce.

- **Account linking.** The first sign-in links the account to the provider's subject id. From then on, that id decides who someone is, whatever the name claim says later. An account already linked to someone else can't be claimed.
- **Accounts made by SSO** have no password until an admin resets one.
- **In the app,** **Sign In with SSO** opens the provider in your browser and comes back to Insomnium with a token.
- **For git on the command line,** open `<your server's URL>/auth/oidc/start` in a browser: after signing in, it shows a new access token once.

**Roles,** for each collection: a **viewer** can clone and pull, an **editor** can also push, and an **owner** can also manage its members and read its log. The person who makes a collection owns it. An admin owns every collection and manages the accounts. Someone who isn't a member gets a "not found", so they can't tell a collection exists.

**The log** records each push (who, and which branches moved from which commit to which), fetches (at most once every 10 minutes per person and collection), and changes to collections, members, accounts and tokens. Ten failed sign-ins from one address in five minutes block its passwords for five minutes; access tokens still sign in. Behind a reverse proxy, set `INSOMNIUM_TEAM_TRUSTED_PROXIES`, or every member shares the proxy's address. A token that goes unused for 180 days stops working, and a new password ends all of that user's tokens. Pushes are capped at 200 MB (`INSOMNIUM_TEAM_MAX_PUSH_MB`).

**Admin commands,** run in the container:

```sh
docker exec insomnium-team node /app/dist/index.js team user add lee          # prints lee's password
docker exec insomnium-team node /app/dist/index.js team user add max --admin
docker exec insomnium-team node /app/dist/index.js team user reset-password lee
docker exec insomnium-team node /app/dist/index.js team user list
```

**The API,** at `/api`, signed in with Basic (your name, and your password or a token) or `Authorization: Bearer <token>`. Request bodies are JSON, sent as `Content-Type: application/json`:

| | |
|---|---|
| `GET /api/me` | Who you are. |
| `GET /api/collections` | The collections you can use, with your role and the clone URL. |
| `POST /api/collections` `{"name": "Shop API"}` | A new collection, which you own. Its slug comes from the name, or give `slug`. |
| `DELETE /api/collections/<slug>` | (owner) Moved to `/data/trash`, not deleted. |
| `GET /api/collections/<slug>/members` | Who has which role. |
| `PUT /api/collections/<slug>/members/<user>` `{"role": "editor"}` | (owner) Add someone, or change their role. |
| `DELETE /api/collections/<slug>/members/<user>` | (owner) Take someone off. A collection keeps one owner. |
| `GET /api/collections/<slug>/audit` | (owner) Its log, newest first; `?before=<id>` for the next page. |
| `GET /api/tokens`, `POST /api/tokens` `{"label": "laptop"}`, `DELETE /api/tokens/<id>` | Your access tokens. A new one's secret is shown once; only its hash is kept. Making one takes your password, not a token. |
| `PUT /api/password` `{"current": "…", "password": "…"}` | Change your password (10 characters at least). Your access tokens stop working. |
| `GET /api/users`, `POST /api/users` `{"name": "lee", "admin": false}`, `PUT /api/users/<name>` `{"admin": true, "resetPassword": true}`, `DELETE /api/users/<name>` | (admin) Accounts. A new user, or a reset, gets a password made for them, returned once. |
| `GET /api/audit` | (admin) Everything's log. |

| | |
|---|---|
| `--data <dir>` | Where it keeps everything (`INSOMNIUM_TEAM_DATA`; default `/data`). |
| `--port <n>`, `--host <address>` | Where it listens (`INSOMNIUM_PORT`, `INSOMNIUM_HOST`; default 0.0.0.0:8080). |
| `--public-url <url>` | How people reach it, for clone URLs (`INSOMNIUM_TEAM_URL`); otherwise from each request, or a trusted reverse proxy's `X-Forwarded-Host`. |
| `INSOMNIUM_TEAM_TRUSTED_PROXIES` | The reverse proxies in front of it, by address (`127.0.0.1,172.17.0.1`). Only their `X-Forwarded-For`, `-Proto` and `-Host` are believed. |
| `INSOMNIUM_TEAM_MAX_PUSH_MB` | The biggest push it takes, in MB (default 200). |

## Not yet

- Team secrets (shared environment values kept on the team server) come next.
- OAuth 2 flows that need a browser (authorization code, implicit) can't run here; client credentials and password grants can.
- Tools that edit, and writing back to a repository, are planned.
- Repositories are cloned over http(s) only; for SSH, mount a checkout.
- The image is linux/amd64 only, until libcurl is built for arm64: on a NAS, that's the Intel and AMD models (a Synology "+" model, say), not the ARM ones.

## Develop

`npm run build` here (or `npm run build:server` in `packages/insomnia`) bundles `packages/insomnia/src/server` into `dist/`. `npm run smoke` runs `test/smoke.mjs` against the bundle; `node test/smoke.mjs --image <tag>` runs it against an image.
