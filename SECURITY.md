# Security policy

## Report a vulnerability

Please report it privately, not as a public issue: use **[Report a vulnerability](https://github.com/yokomohoyo/insomnium/security/advisories/new)** in this repository's Security tab. Only the maintainer sees it.

It helps to say which version and system you have, how to reproduce it, and what someone could do with it. Please leave out real credentials and other people's data.

Once a fix is released, it's published as an [advisory](https://github.com/yokomohoyo/insomnium/security/advisories), with credit to you if you'd like it.

## Versions

Fixes go into the next release. Older versions don't get fixes of their own, so please use the [latest one](https://github.com/yokomohoyo/insomnium/releases/latest).

## What counts

Insomnium keeps your data on your computer, and opens files, collections and repositories that other people made. For example, these are vulnerabilities:

- a collection, spec, imported file or Git repository that runs code, reads files or sends your data without asking you
- a response or a web page that can control the app
- saved credentials that are readable where [the documentation](docs/saved-credentials.md) says they're encrypted
- a way around the sign-in or roles of the [team server](docs/team-server.md), or the limits of the [headless server](packages/insomnium-server/README.md)
- a sandboxed [plugin](docs/plugins.md) or a script that gets out of its sandbox

A plugin you've given full access can do what the app can, so that alone isn't one.
