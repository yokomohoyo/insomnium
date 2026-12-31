# Installing

Every download is on the [releases page](https://github.com/yokomohoyo/insomnium/releases/latest). Files are named `Insomnium.Core-<version>`, with `-arm64` after the version for Windows and Linux on Arm.

| | Files | For |
|---|---|---|
| macOS | `.dmg`, `.zip` | Apple silicon only |
| Windows | `.exe` (setup), `-portable.exe` | x64 and arm64 |
| Linux | `.deb`, `.rpm`, `.AppImage`, `.tar.gz` | x64 and arm64 |
| Linux | `.snap` | x64 only |

## macOS

Download the `.dmg` and drag Insomnium to Applications, or use Homebrew:

```sh
brew tap yokomohoyo/tap
brew trust yokomohoyo/tap
brew install --cask yokomohoyo/tap/insomnium
```

Homebrew won't load casks from a third-party tap until you trust it, so the install fails without `brew trust`.

The builds are for Apple silicon: there's none for Intel Macs, which Electron no longer supports. They're signed and notarized with the maintainer's Apple Developer ID.

## Windows

`Insomnium.Core-<version>.exe` is a setup wizard. It installs for you alone, which needs no administrator rights, or for everyone on the computer, and lets you choose the folder. `Insomnium.Core-<version>-portable.exe` runs without installing anything. On Windows on Arm, take the `-arm64` ones: `Insomnium.Core-<version>-arm64.exe` and `Insomnium.Core-<version>-arm64-portable.exe`.

- To install without the wizard, run `Insomnium.Core-<version>.exe /S`. That installs for the current user; add `/allusers` to install for everyone.
- Versions up to 0.8 came with a different installer. Installing over one of those removes the old copy and its shortcuts. Your collections and settings are kept: they are in `%APPDATA%\Insomnium`, which neither installing nor uninstalling touches.
- From 0.16.0 the builds are signed through Azure Artifact Signing: the installer, the portable build, the app and every library in it, which is what Smart App Control asks for. The publisher Windows shows is the maintainer, **Phillip Miller**; a file's **Properties > Digital Signatures** tab shows it too. Windows SmartScreen can still ask about a new release until enough people have run it: choose **More info**, check the publisher, then **Run anyway**.
- 0.15.0 and earlier aren't signed, so SmartScreen always asks, and Smart App Control blocks them.

## Debian and Ubuntu

Download the `.deb` and install it:

```sh
sudo apt install ./Insomnium.Core-<version>.deb
```

That also adds this project's APT repository, so updates arrive through `apt upgrade` like any other package's. To add the repository yourself instead, with nothing to download first:

```sh
curl -fsSL https://yokomohoyo.github.io/insomnium/apt/insomnium-archive-keyring.gpg \
  | sudo tee /usr/share/keyrings/insomnium-archive-keyring.gpg > /dev/null

echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/insomnium-archive-keyring.gpg] https://yokomohoyo.github.io/insomnium/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/insomnium.list

sudo apt update && sudo apt install insomnium
```

It has packages for x64 (amd64) and arm64. How it works, and how to install the `.deb` without it: [APT repository](apt-repository.md#opting-out).

## Fedora, RHEL and openSUSE

```sh
curl -fsSL https://yokomohoyo.github.io/insomnium/rpm/insomnium.repo \
  | sudo tee /etc/yum.repos.d/insomnium.repo

sudo dnf install insomnium
```

On openSUSE:

```sh
sudo zypper addrepo https://yokomohoyo.github.io/insomnium/rpm/insomnium.repo
sudo zypper install insomnium
```

The repository has packages for x64 and arm64, and updates then arrive with `dnf upgrade` or `zypper update`. Its index is signed with the key the APT repository uses, and the package is the release's `.rpm`: see [the RPM repository](apt-repository.md#the-rpm-repository).

## Arch Linux

```sh
curl -fsSLO https://yokomohoyo.github.io/insomnium/arch/insomnium-archive-keyring.gpg
sudo pacman-key --add insomnium-archive-keyring.gpg
sudo pacman-key --lsign-key 5026C27EB9112C196690F95A5DC192AB886D02B1

printf '\n[insomnium]\nServer = https://yokomohoyo.github.io/insomnium/arch/$arch\n' \
  | sudo tee -a /etc/pacman.conf

sudo pacman -Sy insomnium-bin
```

Updates then arrive with `pacman -Syu`. The repository is for x64. The package and the repository's database are signed with the key the APT repository uses, and the package is the release's `.deb` repackaged: see [its PKGBUILD](../packages/insomnia/packaging/aur/insomnium-bin/PKGBUILD).

The `insomnium-bin` package on the AUR isn't maintained by this project and is still on 0.2.3 ([#121](https://github.com/yokomohoyo/insomnium/issues/121)).

## Other Linux systems

- **AppImage:** make it executable (`chmod +x`) and run it. Nothing is installed.
- **tar.gz:** unpack it and run `insomnium` in the folder.
- **Snap:** the file isn't from the Snap Store, so it installs with `sudo snap install --dangerous ./Insomnium.Core-<version>.snap`. Then run `sudo snap connect insomnium:password-manager-service`, so it can reach your keyring for [saved credentials](saved-credentials.md).

These don't update themselves. Neither do the macOS and Windows downloads: **Help > Check for Updates…** says when there's a new release, and **Check for new releases** in Preferences looks once a day (it's off until you turn it on).

## Check a download

Each release lists its files' SHA-256 sums, in `SHA256SUMS-macos.txt`, `SHA256SUMS-windows.txt` and `SHA256SUMS-ubuntu.txt` (and `-arm64` ones for Windows and Linux on Arm). With the GitHub CLI you can also check that a file was built by this repository:

```sh
gh attestation verify <file> --repo yokomohoyo/insomnium
```

## Moving from Insomnia

Export your data from Insomnia and [import](import-export.md) the file, from a collection's menu or **Preferences → Data**.

Or copy Insomnia's data folder, before you start Insomnium for the first time. That suits the versions Insomnium was forked from, up to 2023.5:

- Linux: `cp -r ~/.config/Insomnia ~/.config/Insomnium`
- macOS: `cp -R ~/Library/Application\ Support/Insomnia ~/Library/Application\ Support/Insomnium`
- Windows (Command Prompt): `xcopy /E /I "%APPDATA%\Insomnia" "%APPDATA%\Insomnium"`

The copy leaves Insomnia as it was. If something looks wrong afterwards, [open an issue](https://github.com/yokomohoyo/insomnium/issues).

## From source

See [Building from source](building.md).
