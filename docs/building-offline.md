# Building from source without a network

For packagers whose build runs with no network (Flatpak, Nix, distribution
build farms). A normal build downloads three things; each has an offline
route.

| Downloaded | By | Offline |
| --- | --- | --- |
| npm packages | `npm ci` | a filled npm cache and `npm ci --offline` |
| the prebuilt `node_libcurl.node` | node-libcurl's install script | built from source against the system's libcurl |
| Electron | electron-builder, when packaging | an unpacked Electron passed as `electronDist` |

## What the build needs

- Node.js 24.18 or later and npm 11.
- A C++20 compiler, Python and make, for node-gyp.
- libcurl's development files with `curl-config` on the path. The binding is
  built and tested with libcurl 8.23; it is linked dynamically, so the same
  libcurl must be there when the app runs.
- Electron's headers for the version in `.npmrc`, where node-gyp looks for
  them (`~/.cache/node-gyp/<version>`), or `npm_config_nodedir` pointing at
  them.
- The Electron release for the platform, unpacked. Its version is the
  `electron` entry in `package-lock.json`.

## Steps

Install the packages, building the binding from source:

```shell
npm_config_build_from_source=true npm ci --offline
```

That needs node-libcurl 5.2.0-insomnium.3 or later. Other native packages
with an install script (`ssh2`, `cpu-features`) are optional accelerators:
if theirs fails, the install goes on and the app uses its JavaScript path.

Build the app, then package it unpacked:

```shell
npm run app-build
cd packages/insomnia
npx electron-builder build --config electron-builder.config.js --publish never --linux dir -c.electronDist=/path/to/unpacked/electron
```

The app is then in `packages/insomnia/dist/linux-unpacked`, started by its
`insomnium` binary.

`npm run verify:libcurl` checks the prebuilt binaries' checksums, so it
fails on a source build by design; it is a step of this project's own CI,
not of the build.
