# Saved credentials

Insomnium encrypts the credentials it keeps for you before writing them to its database: OAuth 2 access, refresh and ID tokens, Git Sync credentials, client certificate passphrases, team server sign-ins, the values of [secret variables](getting-started.md#environments), and the proto, MCP and AI tokens in Preferences. Each value is encrypted with AES-256-GCM under a key that your operating system's keychain protects (macOS Keychain, Windows DPAPI, or GNOME Keyring / KWallet on Linux). The key is created the first time it's needed: when you first save one of these, or at the first launch of this version if you already have some. That is when a keychain prompt may appear.

## What this does not cover

- values you type into requests, auth tabs and environments, unless the variable is marked **Secret**;
- response history and timelines (the `responses` folder), which keep what was sent and received, each request's `Authorization` header included. The exception is OAuth 2 token requests: their responses and timelines are kept with the tokens, the client secret, the code and any password replaced by `••••••`;
- `~/.insomnium/mcp.json`, which holds the MCP token while the MCP server runs, so tools can find it.

## How it behaves

- **Another computer or account.** Copying the data folder copies the encrypted values but not the key, which stays with your OS account. Saved credentials read as empty there and Insomnium tells you so. Enter them again and they're saved under a new key.
- **Linux without a keyring.** When no keyring is reachable, Electron falls back to a built-in key, which only obfuscates. Insomnium still saves your credentials and tells you once. Run and unlock GNOME Keyring or KWallet for real protection; the next launch that finds it moves your credentials to a new key. The snap reaches the keyring only after `sudo snap connect insomnium:password-manager-service`.
- **Locked or unavailable keychain.** If the keychain can't unlock the key, or keeps not answering for 30 seconds, credentials you enter still work for that session but are not written to disk, not even in plain text. Encrypted ones saved earlier read as empty until it can; ones an earlier version saved in plain text stay readable, and in plain text, until a launch with a working keychain. You'll see a notice when this happens.
- **Copies from earlier versions.** Earlier versions stored these in plain text. On the first launch with a working keychain Insomnium encrypts them in `insomnia.sqlite` and compacts the file, but it leaves other copies alone: the copy of your data it takes in the `backups` folder on each upgrade (the newest three are kept), the `insomnia.*.db` files from versions that predate the SQLite store, any copies of the data folder you made, and the original Insomnia folder if you migrated from it. Delete those if that matters to you.
- **Downgrading.** Older versions can't read the encrypted values, so re-enter saved credentials there.
