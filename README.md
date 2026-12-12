# Insomnium API Client

Insomnium is a 100% local and privacy-focused open-source API client for testing GraphQL, REST, WebSockets, Server-sent events and gRPC in development/production.

- ✅ works 100% offline, the way a local testing tool should behave <br>
- ✅ no cloud services, no tracking/communication to external servers behind the scene <br>
- ✅ share collections with your team from a [server on your own network](#team-server) <br>

[![license](https://img.shields.io/github/license/yokomohoyo/insomnium.svg)](LICENSE)
[![GitHub Discussions](https://img.shields.io/github/discussions/yokomohoyo/insomnium)](https://github.com/yokomohoyo/insomnium/discussions)

![Insomnium API Client](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/v0.9.png)

## Current Status

Insomnium is actively maintained. Recent work includes a full dependency security pass (Electron upgraded, native modules refreshed, application-layer security fixes), CI hardening, and packaged builds for macOS / Windows / Linux on every release. Issues and pull requests are welcome.

## General

Insomnium has no user login, tracking or analytics: it is a 100% local app. (And runs faster!)

**Getting around:** the rail on the left switches between a collection's requests, tests and flows (and its spec, for a design document). The top bar shows where you are: the project's name leads back to all its collections, and the collection's name opens its menu, including **Switch to** another one. **Ctrl+P** (**⌘P**) searches the collection's requests and jumps to other collections too. On Windows and Linux the menu bar stays hidden in new installs; press **Alt** to show it.

**[Documentation](docs/README.md)**: getting started; a guide for each kind of request ([GraphQL](docs/graphql.md), [gRPC](docs/grpc.md), [WebSocket, Socket.IO and MQTT](docs/websockets.md), [event streams](docs/event-streams.md) and [MCP](docs/mcp-requests.md)); template tags, scripts, tests and the runner, flows, the mock server, Git Sync and Folder Sync, import and export, design documents, plugins, and the [MCP automation server](docs/mcp-server.md).

## Download

Insomnium is available for Mac, Windows, Ubuntu, Debian, CentOS, Fedora and [can be downloaded here](https://github.com/yokomohoyo/insomnium/releases). macOS builds are signed and notarized with the maintainer's Apple Developer ID; Windows builds after 0.15.0 are signed too (see [Windows installer](#windows-installer)). On Arch Linux, use [this project's pacman repository](#arch-linux-pacman): the `insomnium-bin` AUR package is not maintained by this project and is still on 0.2.3 ([#121](https://github.com/yokomohoyo/insomnium/issues/121)).

### macOS (Homebrew)

```sh
brew tap yokomohoyo/tap
brew trust yokomohoyo/tap
brew install --cask yokomohoyo/tap/insomnium
```

Homebrew won't load casks from a third-party tap until you trust it, so the install fails without `brew trust`.

### Debian / Ubuntu (APT)

```sh
curl -fsSL https://yokomohoyo.github.io/insomnium/apt/insomnium-archive-keyring.gpg \
  | sudo tee /usr/share/keyrings/insomnium-archive-keyring.gpg > /dev/null

echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/insomnium-archive-keyring.gpg] https://yokomohoyo.github.io/insomnium/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/insomnium.list

sudo apt update && sudo apt install insomnium
```

The repository has packages for x64 (amd64) and arm64.
Updates then arrive through `apt upgrade` like any other package. Installing the
`.deb` directly also registers this repository, so a downloaded `.deb` stays up
to date too — see [docs/apt-repository.md](docs/apt-repository.md) for details
and how to opt out.

### Fedora / RHEL / openSUSE (dnf, zypper)

```sh
curl -fsSL https://yokomohoyo.github.io/insomnium/rpm/insomnium.repo \
  | sudo tee /etc/yum.repos.d/insomnium.repo

sudo dnf install insomnium
```

On openSUSE: `sudo zypper addrepo https://yokomohoyo.github.io/insomnium/rpm/insomnium.repo`,
then `sudo zypper install insomnium`. The repository has packages for x64 and
arm64, and updates then arrive with `dnf upgrade` or `zypper update`. Its
index is signed with the key the APT repository uses, and the package is the
release's `.rpm`: see [docs/apt-repository.md](docs/apt-repository.md#rpm-repository).

### Arch Linux (pacman)

```sh
curl -fsSLO https://yokomohoyo.github.io/insomnium/arch/insomnium-archive-keyring.gpg
sudo pacman-key --add insomnium-archive-keyring.gpg
sudo pacman-key --lsign-key 5026C27EB9112C196690F95A5DC192AB886D02B1

printf '\n[insomnium]\nServer = https://yokomohoyo.github.io/insomnium/arch/$arch\n' \
  | sudo tee -a /etc/pacman.conf

sudo pacman -Sy insomnium-bin
```

Updates then arrive with `pacman -Syu`. The package and the repository's
database are signed with the key the APT repository uses, and the package is
the release's `.deb` repackaged: see
[its PKGBUILD](packages/insomnia/packaging/aur/insomnium-bin/PKGBUILD).

### Windows installer

`Insomnium.Core-<version>.exe` is a setup wizard. It installs for you alone, which needs no administrator rights, or for everyone on the computer, and lets you choose the folder. `Insomnium.Core-<version>-portable.exe` runs without installing anything. On Windows on Arm, take the `-arm64` ones: `Insomnium.Core-<version>-arm64.exe` and `Insomnium.Core-<version>-arm64-portable.exe`.

- To install without the wizard, run `Insomnium.Core-<version>.exe /S`. That installs for the current user; add `/allusers` to install for everyone.
- Versions up to 0.8 came with a different installer. Installing over one of those removes the old copy and its shortcuts. Your collections and settings are kept: they are in `%APPDATA%\Insomnium`, which neither installer nor uninstalling touches.
- Builds after 0.15.0 are signed through Azure Artifact Signing: the installer, the portable build, the app and every library in it, which is what Smart App Control asks for. The publisher Windows shows is the maintainer, **Phillip Miller**; a file's **Properties > Digital Signatures** tab shows it too. Windows SmartScreen can still ask about a new release until enough people have run it: choose **More info**, check the publisher, then **Run anyway**.
- 0.15.0 and earlier aren't signed, so SmartScreen always asks, and Smart App Control blocks them.
- Each release lists the files' SHA-256 sums in `SHA256SUMS-windows.txt`, and `gh attestation verify <file> --repo yokomohoyo/insomnium` checks that a download was built here.

Alternatively, you can build Insomnium from source on your local machine using `npm run app-package`.

## GraphQL

A **GraphQL Request** completes fields and arguments from the server's schema as you type, underlines mistakes, and checks the query variables against the types the operation declares. The schema comes by introspection, with the request's own headers and auth, or from a file when introspection is off.

![A GraphQL query, its response and the schema documentation](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/graphql.png)

- **Documentation explorer:** browse and search the schema's types and fields, or click one in the query to open it.
- **Still an HTTP request:** auth, headers, scripts, assertions and examples work, and the runner and flows send it like any other.
- **Subscriptions** run over a WebSocket request.

How to use it: [docs/graphql.md](docs/graphql.md).

## WebSocket, Socket.IO and MQTT

A **WebSocket Request** keeps a connection open to send messages and watch what comes back. It also speaks Socket.IO, MQTT and GraphQL subscriptions over that connection.

![A WebSocket connection with the messages sent and received](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/websocket.png)

- **Messages** as JSON or raw text, or binary frames written as hex or base64. Save the ones you send often with the request.
- **Events:** everything sent and received, newest first, to filter, search and open in full.
- **The opening request** takes query parameters, headers, auth, the proxy and client certificates, as an HTTP request does.

How to use it: [docs/websockets.md](docs/websockets.md).

## Event streams and model replies

An **Event Stream Request** connects to a Server-Sent Events endpoint, with any method and body, and lists the events as they arrive. Each connection is kept in the response history.

When the stream is a language model's reply, the **LLM** tab puts the reply together as it streams, with the model, the tokens used, the time to the first token, tokens a second and why it stopped. It reads OpenAI-compatible chat completions, OpenAI's Responses API and Anthropic's Messages API. **LLM Request**, in a collection's **+** menu, starts one.

![A model's streamed reply with its tokens and timing](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/llm.png)

How to use it: [docs/event-streams.md](docs/event-streams.md).

## MCP requests

An **MCP Request** tries out a Model Context Protocol server the way an AI agent would use it: connect over HTTP or start it as a command, see what it offers, and call its tools, prompts and resources by hand. It's for checking a server you're building, or one you're about to give an agent.

![An MCP server's tools, with one called and its result](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/mcp-request.png)

- **Tools, prompts and resources:** each tool's arguments start from its input schema, and the ones you last used are kept with the request.
- **A command asks first:** before a STDIO server runs, Insomnium shows the exact command and asks.

How to use it: [docs/mcp-requests.md](docs/mcp-requests.md). To let an agent use *your collections* instead, see the [MCP automation server](#mcp-automation-server).

## gRPC

Insomnium is a full gRPC client. Create a new request and pick the **gRPC** type to get started.

![A server-streaming gRPC call, with the messages it received](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/grpc.png)

- **All four method types** — unary, server-streaming, client-streaming, and bidirectional streaming. Responses stream into the response pane in real time.
- **Two ways to load your API surface:**
  - **Import `.proto` files** — add a single file or import a whole directory tree (includes are resolved automatically, and the bundled `google/protobuf/*` well-known types are available).
  - **Server reflection** — point Insomnium at a server with reflection enabled and it discovers the available services and methods for you.
- **URL schemes** — use `grpc://host:port` for plaintext or `grpcs://host:port` for TLS. If you omit the scheme, TLS is inferred for common conventions (port `:443`, `*.run.app` Cloud Run, and `*.googleapis.com`) so you don't silently send plaintext to a host that requires TLS.
- **Metadata & auth** — attach per-request metadata (headers), chain authentication strategies (Bearer, Basic, GCP ID Token, and more), and use client certificates inherited from the workspace.
- **Request templates** — selecting a method auto-generates a skeleton JSON message from the request type, so you have a starting point to edit.

> Importing protos from a private GitHub repository or the Buf Schema Registry? Add a token under **Preferences → Proto Tokens**. A reflection server behind auth gets the request's own headers.

How to use all of it: [docs/grpc.md](docs/grpc.md).

## Scripts and tests

Check a response without code, with code, or both.

![A request's scripts, and its test results after a send](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/scripts.png)

- **Assertions:** checks on the status code, a header, the body, a JSON path or the response time, picked from menus. A body can also be checked against a JSON Schema, or against the response schema in the collection's API spec.
- **Scripts:** a pre-request and an after-response script in JavaScript, to change the request, keep a token or an id for the next one, and test the response with `insomnia.test` and `insomnia.expect`. `pm` is the same API, so common Postman scripts work as written.
- **A sandbox:** scripts run in QuickJS, apart from the app, with no network, files or Node. A script in a collection someone shared can change that collection's request and environment, and nothing else.
- **Results:** the response's **Tests** tab lists each assertion and script test, with what was found when one fails, and what the scripts logged.
- **Security checks:** the response's **Security** tab lists what it says about the API's security, by the OWASP API Security Top 10: plain http, credentials in the URL, unsigned tokens, missing headers, cookie flags, stack traces. **Run Security Tests** then tries the API: without its credentials, with a forged token, as another user, with less privilege, from another site, with a quote in a parameter. **Security Checks** in a collection's or folder's menu does it for every request, with a Markdown, JSON or SARIF report, and for a design document says which requests its spec doesn't describe. See [docs/security-checks.md](docs/security-checks.md).
- **Fuzzing:** **Fuzz** in a request's menu sends it many times, each with one value swapped for a payload (SQL, paths, odd types, fields to slip in, or your own), and shows which answers stood out. The request's scripts run for every attempt, to sign what's sent, say what counts, and clean up. See [docs/fuzzing.md](docs/fuzzing.md).
- **Comparer and decoder:** **Compare Responses** in the response history shows what one response has that another hasn't, in the status, headers and body; **Decoder** converts a value between URL, Base64, hex, HTML and escapes, lays out a JSON Web Token, and hashes. See [docs/comparer-and-decoder.md](docs/comparer-and-decoder.md).

More: [docs/testing.md](docs/testing.md) and [docs/scripts.md](docs/scripts.md).

## Runner, reports and load tests

**Run Collection** (in a collection's menu, or a folder's) sends its requests in order and checks their assertions, once or over many iterations, with a CSV or JSON data file for a row of variables per iteration.

![A collection run, with each request's latency and where its time went](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/runner.png)

- **Numbers per request:** p50, p95, max and standard deviation, the first iteration's time against the rest (the cold start), response size, and a bar of where the time goes: DNS, connecting, TLS, waiting for the first byte, and download.
- **Reports to keep or share:** save the run as HTML (one page, no scripts), CSV, JSON or JUnit XML.
- **Compare with an earlier run:** choose a saved JSON report and each request's p95 shows its change, red when slower and green when faster.
- **Load test mode:** virtual users send the requests again and again for a set time, with ramp-up and think time. A chart shows each second's requests, failures and latency, and thresholds (p95, p99, error rate) say whether the API held up.

![A load test, with its chart, thresholds and numbers per request](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/load-test.png)

The same runner works in CI from the container: `insomnium-server run` (with `--baseline last.json` to fail when a request got slower) and `insomnium-server load`. Every option: [Run a collection in CI](packages/insomnium-server/README.md#run-a-collection-in-ci) and [Load test a collection](packages/insomnium-server/README.md#load-test-a-collection).

## Flows

A flow sends a collection's requests in the order you draw them on a canvas. Between them it can check a response and go one way or the other, take a value from a response for the requests after, or wait: log in, keep the token, then fetch with it; poll until a job is done.

![A flow of requests, a condition and a variable, after a run](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/flows.png)

- **Steps:** a request, a condition on the last response (with a **Yes** and a **No** way out), a variable set from text or from part of the response, and a delay.
- **Runs:** each step is outlined as it runs, and **Last Run** lists them with each request's status, time and size, then the variables the flow set.
- **Part of the collection:** a flow is exported, imported and committed with its requests.

How to use them: [docs/flows.md](docs/flows.md).

## Mock server

A collection's mock server answers as its requests would, with their saved examples: for a front end to develop against before the API exists, or for tests that shouldn't reach a real service.

![A mock server, its routes and the requests it answered](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/mock-server.png)

- **Matching:** by method and path, where `:id` parameters and `{{ variables }}` match anything. The `x-mock-response-name` and `x-mock-response-code` headers choose between a request's examples.
- **Live answers:** template tags in an example are rendered on each answer, and an edited example changes the next one.
- **On this computer only:** it listens on `127.0.0.1`, and the dialog shows each request it gets.
- **Without the app:** `insomnium-server mock` runs the same mock from an exported collection, in a container or CI.

How to use it: [docs/mock-server.md](docs/mock-server.md).

## Design documents

A design document is a collection with an API spec at its heart: OpenAPI 3, Swagger 2.0, or AsyncAPI 2 or 3.

![An OpenAPI spec with its lint warnings and documentation preview](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/design-document.png)

- **Linting as you type**, with Spectral's rules or a ruleset file of your own, and the OWASP API Security Top 10 rules when you turn them on. Click a problem to go to its line.
- **Preview** the spec as API documentation, beside the editor.
- **Generate Request Collection** makes a request for each operation, in folders by tag. Generate again after changing the spec and the requests follow it, keeping the bodies, auth, scripts and assertions you've added.
- **Check responses against it:** an assertion can require that a response matches the spec's schema for it.

How to use them: [docs/design-documents.md](docs/design-documents.md).

## Git Sync and Folder Sync

**Git Sync** keeps a collection or design document in a Git repository you host anywhere: GitHub, GitLab, Bitbucket, Gitea, a [team server](#team-server) or your own. It connects over HTTPS with a token or over SSH with your keys, and has branches, commits, history, pulls and pushes. With no URL, the repository stays on this computer.

![The commit dialog, listing the changed requests and what changed in each](https://raw.githubusercontent.com/yokomohoyo/insomnium/main/screenshots/git-sync.png)

The commit dialog lists what changed, request by request and field by field, so you choose what goes in.

**Folder Sync** keeps a collection in a folder as readable YAML, a file per request, and keeps the two in step: edit a request in the app and its file changes, edit the file and the request changes. Use it to review a collection in pull requests, or to keep it next to the code of the API it tests. The folder gets a JSON Schema too, so your editor completes and checks the files.

More: [docs/git-sync.md](docs/git-sync.md), [docs/folder-sync.md](docs/folder-sync.md) and [docs/editors.md](docs/editors.md).

## AI assistant

The AI assistant writes a request from a description, and a commit message from your changes, with a model you choose: one on your computer (Ollama, LM Studio, llama.cpp) or any OpenAI-compatible API with your own key. Insomnium has no AI service of its own, and sends nothing until you ask for a suggestion. What it sends are names: the variables' names for a request, the changed requests and fields for a commit message. Not their values.

How to set it up: [docs/ai-assistant.md](docs/ai-assistant.md).

## Import and export

Import Postman collections and environments, Insomnia, Bruno, Hoppscotch, OpenAPI and Swagger, HAR, cURL and WSDL, from a file, a URL or the clipboard: Insomnium works out the format and shows what it found first. Postman's scripts, saved responses and dynamic variables come across as scripts, examples and template tags. **Capture Traffic…** records the requests an app or a script sends through a proxy on this computer, to keep as requests. Every format, and what can be exported: [docs/import-export.md](docs/import-export.md).

## MCP automation server

Insomnium can expose **itself** as a [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server, so MCP-aware tools — like Claude Code — can list, inspect, create, and run your saved requests programmatically. This lets an AI assistant understand and drive your API collections directly.

**Enable it:** open **Preferences → Automation (MCP)** and toggle on *Enable MCP automation server*. The server is **disabled by default**.

- Optionally set a fixed **port** (`0` lets the OS pick a free one; a fixed port keeps the connection URL stable across restarts).
- Copy the auto-generated **Bearer token**, the **connection URL**, or the ready-to-paste one-line install command, e.g.:

  ```sh
  claude mcp add --transport sse insomnium http://127.0.0.1:<port>/sse --header "Authorization: Bearer <token>"
  ```

**Security:** the server binds to loopback only (`127.0.0.1`), is gated by a Bearer token (regenerable from the same screen), and uses Server-Sent Events (SSE) over HTTP. It is never exposed to your network.

**What connected tools can do** — the exposed tool surface covers:

- **Projects & workspaces** — list/create projects, workspaces (collections or design docs), and folders.
- **Organizing** — rename, move, convert and copy workspaces (`update_workspace`, `duplicate_workspace`); rename projects and delete empty ones; rename, move, copy and delete folders.
- **Request introspection** — list HTTP, Event Stream, gRPC, WebSocket and MCP requests, read full request details, read recent responses (including the last response body), and list what a response says about the API's security (`audit_response`).
- **Execution** — `send_http_request` and `send_grpc_request` (all four gRPC method types), with optional environment and timeout overrides.
- **Mutation** — create requests of every type the app makes (HTTP, GraphQL, Event Stream, gRPC, WebSocket, MCP), update, copy and delete them; create folders.
- **Collections** — run a workspace's or folder's requests with their assertions (`run_requests`), import any format the app imports (`import_collection`), export as Insomnium, Postman or OpenAPI (`export_workspace`), and list, set and delete cookies (values only on request).
- **Design documents** — read and set a design document's spec (`get_spec`, `set_spec`), lint it with Spectral (`lint_spec`) and generate its requests from it (`generate_requests_from_spec`), list, create, change and delete its unit test suites and tests and its flows, and run a flow step by step (`run_flow`).
- **Response examples** — list, create, change and delete a request's examples, which the mock server answers with.
- **Auth strategies** — list, add, update, and remove authentication on a request.
- **Environments** — list environments, read the active one, and switch it.
- **Proto/gRPC** — list and import `.proto` files (single file or directory), inspect services/methods, and update gRPC metadata.
- **Search and code** — find requests, folders and environments by name or URL across workspaces (`search`), and turn a request into code in any language Generate Code offers, such as cURL, fetch or Python requests (`generate_code`).
- **Live connections** — open a WebSocket, Socket.IO, MQTT or GraphQL subscription and send and read its messages; open an event stream (Server-Sent Events) and read what it received; connect an MCP request to its server and call its tools. The app's window shows the same connection.
- **Mock servers** — start and stop a collection's mock server and read the requests it got.
- **Asks you first** — running a design document's unit tests (`run_test_suite`), a request's or collection's security tests (`run_security_tests`, `run_security_checks`), fuzzing a request (`fuzz_request`), Git commit, pull and push, and an MCP request that runs a command each open a confirmation in the app, with **Cancel** the default.

Connected tools also get an `insomnium://instructions` resource: how to find, send and check requests with these tools. For clients that do better with fewer tools, `npx insomnium-mcp --minimal` (or `…/sse?tools=minimal`) offers just the core ones: search, read and edit requests, environments, send, run, and generate code.

To connect an MCP client without copying the token, use the `insomnium-mcp` launcher, which reads it from the running app: `claude mcp add insomnium npx insomnium-mcp`.

The whole guide, with what a client can see: [docs/mcp-server.md](docs/mcp-server.md). To try out an MCP server of your own instead, use an [MCP request](docs/mcp-requests.md).

## Command line

`insomnium-cli` drives a running Insomnium from your terminal, a script or a coding agent. It talks to the [MCP automation server](#mcp-automation-server) above, so turn that on first. Anything it changes shows up in the app straight away.

```sh
npm i -g insomnium-cli        # or run it without installing: npx insomnium-cli …
```

- `insomnium tools` lists every tool the app offers, and `insomnium describe <tool>` shows its arguments.
- `insomnium call <tool>` runs one, with `--arg key=value` (repeatable) or `--args '<json>'`.
- `insomnium status` checks the app is reachable.
- `--json` prints raw JSON for scripts and agents. A tool that fails exits with `2`, so a script can stop on it.

```sh
insomnium call list_workspaces                                # your collections, with ids
insomnium call list_requests --arg workspaceId=wrk_123        # every request in one
insomnium call send_http_request --arg requestId=req_123      # send it, with its environment, auth and scripts
insomnium call run_requests --arg parentId=fld_123 --json     # run a folder and check its assertions
```

**For coding agents:** `insomnium agent install` installs a skill for Claude Code (`--dir` for another agent's skills folder) that tells it how to use your collections: find a request, check the environment, send it, read the response and its assertions, and run a folder. The agent can then use the CLI, or connect to the tools directly with `claude mcp add insomnium npx insomnium-mcp`.

Every option: [insomnium-cli](packages/insomnium-cli/README.md).

## Team server

A team can share its collections from a server of its own: a NAS (a Synology, say), a home server, or any machine with Docker. Nothing goes through a cloud service. `insomnium-server team` keeps each collection as a Git repository and serves it for Git Sync. It adds accounts, a role for each person on each collection (viewer, editor or owner), and a log of who pushed what.

Start it with a folder for its data:

```sh
docker run -d --name insomnium-team --restart unless-stopped \
  -p 8080:8080 \
  -v /volume1/docker/insomnium-team:/data \
  -e INSOMNIUM_TEAM_ADMIN=kim \
  ghcr.io/yokomohoyo/insomnium-server team
docker logs insomnium-team   # the admin's password, shown once on the first start
```

Serve it over HTTPS, as every call carries a password or token. Either put a reverse proxy in front (a NAS has one built in; the guide has Caddy and nginx set-ups), or give the server a certificate of its own: mount the PEM files and set `INSOMNIUM_TLS_CERT` and `INSOMNIUM_TLS_KEY`, and it speaks HTTPS on its port, picking up a renewed certificate without a restart:

```sh
docker run -d --name insomnium-team --restart unless-stopped \
  -p 8443:8080 \
  -v /volume1/docker/insomnium-team:/data \
  -v /volume1/docker/tls:/tls:ro \
  -e INSOMNIUM_TLS_CERT=/tls/fullchain.pem \
  -e INSOMNIUM_TLS_KEY=/tls/privkey.pem \
  -e INSOMNIUM_TEAM_ADMIN=kim \
  ghcr.io/yokomohoyo/insomnium-server team
```

The MCP server in the same image takes the same two settings. Then, in Insomnium:

1. Open **Git Clone** in a project, or **Git Settings** in a collection, and choose the **Team Server** tab.
2. Sign in with the server's address, your user name and your password. Insomnium makes an access token for this computer and keeps only that, encrypted (see [Saved credentials](#saved-credentials)).
3. Pick a collection to clone, or one to sync the open collection to. In Git Settings you can also start a new one.
4. Commit, push and pull as with any Git Sync repository.

**Sign Out** in the same tab forgets the sign-in and revokes its token. Git on the command line works too, with your user name and a token.

How to set it up, with HTTPS (behind a proxy or without one), roles, single sign-on, backups and a diagram of how it fits together: [docs/team-server.md](docs/team-server.md). Every option and the API: [Share collections with a team](packages/insomnium-server/README.md#share-collections-with-a-team). Git Sync itself: [docs/git-sync.md](docs/git-sync.md).

## Saved credentials

Insomnium encrypts the credentials it keeps for you before writing them to its database: OAuth 2 access, refresh and ID tokens, Git Sync credentials, client certificate passphrases, and the proto and MCP tokens in Settings, and team server sign-ins. Each value is encrypted with AES-256-GCM under a key that your operating system's keychain protects (macOS Keychain, Windows DPAPI, or GNOME Keyring / KWallet on Linux). The key is created the first time it's needed: when you first save one of these, or at the first launch of this version if you already have some. That is when a keychain prompt may appear.

What this does not cover:

- values you type into requests, auth tabs and environments;
- response history and timelines (the `responses` folder), which keep what was sent and received, each request's `Authorization` header included. The exception is OAuth 2 token requests: their responses and timelines are kept with the tokens, the client secret, the code and any password replaced by `••••••`;
- `~/.insomnium/mcp.json`, which holds the MCP token while the MCP server runs, so tools can find it.

How it behaves:

- **Another computer or account.** Copying the data folder copies the encrypted values but not the key, which stays with your OS account. Saved credentials read as empty there and Insomnium tells you so. Enter them again and they're saved under a new key.
- **Linux without a keyring.** When no keyring is reachable, Electron falls back to a built-in key, which only obfuscates. Insomnium still saves your credentials and tells you once. Run and unlock GNOME Keyring or KWallet for real protection; the next launch that finds it moves your credentials to a new key. The snap reaches the keyring only after `sudo snap connect insomnium:password-manager-service`.
- **Locked or unavailable keychain.** If the keychain can't unlock the key, or keeps not answering for 30 seconds, credentials you enter still work for that session but are not written to disk, not even in plain text. Encrypted ones saved earlier read as empty until it can; ones an earlier version saved in plain text stay readable, and in plain text, until a launch with a working keychain. You'll see a notice when this happens.
- **Copies from earlier versions.** Earlier versions stored these in plain text. On the first launch with a working keychain Insomnium encrypts them in `insomnia.sqlite` and compacts the file, but it leaves other copies alone: the copy of your data it takes in the `backups` folder on each upgrade (the newest three are kept), the `insomnia.*.db` files from versions that predate the SQLite store, any copies of the data folder you made, and the original Insomnia folder if you migrated from it. Delete those if that matters to you.
- **Downgrading.** Older versions can't read the encrypted values, so re-enter saved credentials there.

## Backstory

Insomnium is a fork of [Kong/insomnia at 2023.5.8](https://github.com/Kong/insomnia/tree/core@2023.5.8), the last commit before compulsory account login was introduced. In a sense, Insomnium is a community response to [the latest product update that forces account creation w/o warning](https://news.ycombinator.com/item?id=37680522).

![HN](https://github.com/yokomohoyo/insomnium/blob/main/hn.png?raw=true)

I was among the users who were deeply affected by the recent change. I still think Insomnia is a nice product in general, but I have to disagree with the direction it is going. So I have decided to fork it and make it 100% local and privacy-focused.

> *I choose to walk in shades.* <br>
> *Hearken now, to the song of dusk* <br>
> *The forest venerates your name* <br>
>--- [Insomnium, song of the dusk](https://youtu.be/nTIDh1miBSc)

## Migration from Insomnia

You can use the GUI (under `Preferences/Data`) or copy the data folder directly, before starting Insomnium for the first time:

- Linux: `cp -r ~/.config/Insomnia ~/.config/Insomnium`
- macOS: `cp -R ~/Library/Application\ Support/Insomnia ~/Library/Application\ Support/Insomnium`
- Windows (Command Prompt): `xcopy /E /I "%APPDATA%\Insomnia" "%APPDATA%\Insomnium"`

Feel free to open an issue/discussion if anything weird happens.

## Develop Insomnium

Development on Insomnium can be done on Mac, Windows, or Linux as long as you have [Node.js](https://nodejs.org) and [Git](https://git-scm.com/). See the `.nvmrc` file located in the project for the correct Node version.

<details>
<summary>Initial Dev Setup</summary>

This repository is structured as a monorepo and contains many Node.JS packages. Each package has its own set of commands, but the most common commands are available from the root [`package.json`](package.json) and can be accessed using the `npm run …` command. Here are the only three commands you should need to start developing on the app.

```shell
# Install and Link Dependencies
npm i

# Run Lint
npm run lint

# Run type checking
npm run type-check

# Run Tests
npm test

# Start App with Live Reload
npm run dev
```

### Linux

If you are on Linux, you may need to install the following supporting packages:

<details>
<summary>Ubuntu/Debian</summary>

```shell
# Update library
sudo apt-get update

# Install font configuration library & support
sudo apt-get install libfontconfig-dev
```

</details>

<details>
<summary>Fedora</summary>

```shell
# Install libcurl for node-libcurl
sudo dnf install libcurl-devel
```

</details>

Also on Linux, if Electron is failing during the install process, run the following

```shell
# Clear Electron install conflicts
rm -rf ~/.cache/electron
```

### Windows

If you are on Windows and have problems, you may need to install [Windows Build Tools](https://github.com/felixrieseberg/windows-build-tools)

</details>

<details>
<summary>Editor Requirements</summary>

You can use any editor you'd like, but make sure to have support/plugins for the following tools:

- [ESLint](http://eslint.org/) - For catching syntax problems and common errors
- [JSX Syntax](https://facebook.github.io/react/docs/jsx-in-depth.html) - For React components

</details>

## Bugs and Feature Requests

Before submitting a bug or a feature request, you can read the
[issue guidelines](CONTRIBUTING.md#using-the-issue-tracker).

## Contributing

Please read through our [contributing guidelines](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md). Included are directions for opening issues, coding standards, and notes on development.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. Insomnium has no account, telemetry or analytics. It contacts only what you point it at: the requests you send, your Git remotes, a team server you sign in to, the plugin registry when you install a plugin, an AI model's endpoint if you set one up, and api.github.com for the latest release: once a day only if you turn on "Check for new releases" (off by default), and once each time you choose Check for Updates.

## License

[MIT](LICENSE)
