# Building from source

Insomnium builds on macOS, Windows and Linux. You need [Git](https://git-scm.com/), and [Node.js](https://nodejs.org) in the version `.nvmrc` names, with npm 11 or later.

```shell
git clone https://github.com/yokomohoyo/insomnium.git
cd insomnium

# install and link the packages
npm i

# start the app, reloading as you change it
npm run dev
```

The repository holds several npm packages, as workspaces. The commands you need are in the root [`package.json`](../package.json):

| | |
|---|---|
| `npm run dev` | start the app with live reload |
| `npm run lint` | check the code with ESLint |
| `npm run type-check` | check the types |
| `npm test` | run the unit tests |
| `npm run app-package` | build the app and its installers for your system, into `packages/insomnia/dist` |

An editor with ESLint and TypeScript (TSX) support helps, but any will do. [DEVELOPMENT.md](../DEVELOPMENT.md) describes how the app is put together, and [CONTRIBUTING.md](../CONTRIBUTING.md) how to send a change.

## If the install fails

`npm i` downloads Electron and a prebuilt network library, `node-libcurl`. When there's no prebuilt one for your system, npm compiles it, which needs a C++ compiler, Python and more:

- **Ubuntu and Debian:** `sudo apt-get install libfontconfig-dev`, for the font configuration library.
- **Fedora:** `sudo dnf install libcurl-devel`, for `node-libcurl`.
- **Windows:** Visual Studio's C++ build tools.

If Electron fails to install on Linux, clear what it has downloaded and try again:

```shell
rm -rf ~/.cache/electron
```

To build with no network, as packagers do, see [Building offline](building-offline.md).
