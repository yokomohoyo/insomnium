# Insomnium

Insomnium is a free, open-source desktop app for calling and testing APIs: HTTP, GraphQL, gRPC, WebSocket and Server-Sent Events. It's a fork of Insomnia from before that app required an account.

- ✅ works offline, with your collections kept on your own computer <br>
- ✅ no account, no cloud service and no tracking <br>
- ✅ share collections with your team through Git, or a [server on your own network](docs/team-server.md) <br>

[![license](https://img.shields.io/github/license/yokomohoyo/insomnium.svg)](LICENSE)
[![GitHub Discussions](https://img.shields.io/github/discussions/yokomohoyo/insomnium)](https://github.com/yokomohoyo/insomnium/discussions)

![A collection of requests, with a request's JSON body and its response](screenshots/v0.9.png)

## Download

Every file is on the [releases page](https://github.com/yokomohoyo/insomnium/releases/latest). [Installing](docs/installing.md) has the other ways to install, such as adding a package repository first, and how to check a download.

### macOS (Homebrew)

```sh
brew tap yokomohoyo/tap
brew trust yokomohoyo/tap
brew install --cask yokomohoyo/tap/insomnium
```

Or download the `.dmg`. Insomnium needs a Mac with Apple silicon.

### Windows installer

Run `Insomnium.Core-<version>.exe`, or the `-portable.exe`, which installs nothing. SmartScreen may ask about a new release: the publisher should be **Phillip Miller**, the maintainer. [More on Windows](docs/installing.md#windows).

### Debian and Ubuntu

Download the `.deb` and install it. Updates then arrive with `apt upgrade`.

```sh
sudo apt install ./Insomnium.Core-<version>.deb
```

### Fedora and RHEL

```sh
curl -fsSL https://yokomohoyo.github.io/insomnium/rpm/insomnium.repo | sudo tee /etc/yum.repos.d/insomnium.repo
sudo dnf install insomnium
```

### Arch Linux (pacman)

Add [this project's repository](docs/installing.md#arch-linux), then `sudo pacman -Sy insomnium-bin`. The AUR package of that name is an old version, and isn't this project's.

There are also commands for [openSUSE](docs/installing.md#fedora-rhel-and-opensuse), and an AppImage, a snap and a `.tar.gz` for [other Linux systems](docs/installing.md#other-linux-systems).

## Coming from Postman, Insomnia or Bruno

Export your collections there, then choose **Import** in a collection's menu and pick the file. Insomnium works out the format and shows what it found before it adds anything.

| From | Comes across | Doesn't |
|---|---|---|
| **Postman** | Folders, requests, auth, variables, environments, scripts, and saved responses as examples | Scripts that send requests of their own (`pm.sendRequest`) |
| **Insomnia** | Folders, requests, environments, cookies, API specs, unit tests and scripts | Mock servers |
| **Bruno** (its JSON export) | Folders, requests, auth, variables, environments and assertions | Scripts and tests: they're kept as text in the request's description |

From the first release after 0.18.0, the import dialog also lists what it leaves out of your file, and why.

It reads Hoppscotch, OpenAPI, Swagger, HAR, cURL and WSDL as well. The details, and how to export: [Import and export](docs/import-export.md).

## What it can do

- **Requests:** [HTTP](docs/getting-started.md), [GraphQL](docs/graphql.md), [gRPC](docs/grpc.md), [WebSocket, Socket.IO and MQTT](docs/websockets.md), [event streams](docs/event-streams.md) (language models' replies included), and [MCP servers' tools](docs/mcp-requests.md).
- **Tests:** [assertions](docs/testing.md) picked from menus, and [scripts](docs/scripts.md) in JavaScript that also understand Postman's `pm`.
- **Runner:** [a collection run in order](docs/testing.md#run-a-collection-or-folder), over a data file or as a load test, in the app or in CI.
- **Flows:** [requests on a canvas](docs/flows.md), with conditions, variables and delays between them.
- **Mock server:** [answers from saved examples](docs/mock-server.md), for a front end to develop against.
- **API specs:** [OpenAPI and AsyncAPI documents](docs/design-documents.md), checked as you type, and requests generated from OpenAPI ones.
- **Security:** [checks and tests](docs/security-checks.md) by the OWASP API Security Top 10, a [fuzzer](docs/fuzzing.md), and a [decoder and response comparison](docs/comparer-and-decoder.md).
- **Sharing:** [Git Sync](docs/git-sync.md) with any Git host, [Folder Sync](docs/folder-sync.md) as readable YAML files, and a [team server](docs/team-server.md) you run yourself.
- **AI, if you want it:** [an assistant](docs/ai-assistant.md) that uses a model you choose, on your computer or with your own key, and [an MCP server and command line](docs/mcp-server.md) that let a coding agent use your collections. Both are off until you set them up.
- **Plugins:** [template tags, hooks and themes](docs/plugins.md), including most made for Insomnia.

![A collection run, with each request's latency and where its time went](screenshots/runner.png)

![An OpenAPI spec with its lint warnings and documentation preview](screenshots/design-document.png)

Start with [Getting started](docs/getting-started.md), or see [all the documentation](docs/README.md).

## What it doesn't do

- **No cloud sync.** Your collections are on one computer unless you sync them with Git, a folder or a team server.
- **No accounts,** except on a team server you run.
- **No mobile or browser version,** and none for Intel Macs.

## Privacy

Insomnium has no telemetry or analytics. It contacts only what you point it at: the APIs you send requests to, your Git remotes, a team server you sign in to, the plugin registry when you install a plugin, and an AI model's endpoint if you set one up. It asks api.github.com for the latest release when you choose **Check for Updates**, and once a day only if you turn on **Check for new releases** (it's off to begin with).

### Saved credentials

Tokens and passwords that Insomnium saves for you, such as OAuth 2 tokens and Git sign-ins, are encrypted with a key your operating system's keychain protects. What you type into requests and environments isn't, unless you mark the variable **Secret**. [What is covered, and what to do when a keychain isn't available](docs/saved-credentials.md).

## Bugs and Feature Requests

- **Something is broken:** [open an issue](https://github.com/yokomohoyo/insomnium/issues). The [guidelines](CONTRIBUTING.md#using-the-issue-tracker) say what helps.
- **An idea or a question:** [start a discussion](https://github.com/yokomohoyo/insomnium/discussions).
- **From the app:** **Help > Send Feedback**, from the first release after 0.18.0. It opens a GitHub page in your browser, where you see everything before you post it.

## Contributing

Pull requests are welcome. Please read the [contributing guidelines](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md) first. [Translations](docs/translating.md) need speakers to check them.

### Develop Insomnium

With [Git](https://git-scm.com/) and the [Node.js](https://nodejs.org) version in `.nvmrc`:

```sh
git clone https://github.com/yokomohoyo/insomnium.git
cd insomnium
npm i
npm run dev
```

`npm run app-package` builds the installers. More, and what to do if the install fails: [Building from source](docs/building.md).

## License and credits

[MIT](LICENSE). Insomnium is a fork of [Kong/insomnia at 2023.5.8](https://github.com/Kong/insomnia/tree/core@2023.5.8), the last commit before an account became compulsory: [the backstory](docs/backstory.md).
