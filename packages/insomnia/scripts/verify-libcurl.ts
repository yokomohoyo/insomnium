// Checks node-libcurl's prebuilt binary, which its install script downloads
// from a GitHub release (the lockfile pins only the package around it),
// against the SHA-256 each release build's has.
//
//   npm run verify:libcurl --workspace=packages/insomnia
//
// After moving node-libcurl or the Electron target (.npmrc), take the new
// sums from the fork's release: sha256sum of binding/node_libcurl.node in each
// node_libcurl-v<version>-electron-v<target>-<platform>-<arch>-<libc>.tar.gz.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const LIBCURL_VERSION = '5.2.0-insomnium.3';
// for Electron 45.0, by process.platform-process.arch
export const LIBCURL_BINARIES: Record<string, string> = {
  'darwin-arm64': 'd0ef2624b71f992d1d0a947e00993e92c72418ec8764a789ae7237a3e4134e82',
  'darwin-x64': '87bcfbdfcf3c8e1c14893ec0675293161a9ecd3af0e73d49d7db9519e494666d',
  'linux-x64': '65e10d9f6a59919d43230f4f57a21d5b6ef82798d24339415a9c342fe744e658',
  'win32-x64': '39d9e87e74db2dde4569df0e457733ae75e53d108a47ebebd94bdc205138eb6a',
};

export const LIBCURL_DIR = path.join(__dirname, '..', 'node_modules', '@getinsomnia', 'node-libcurl');

// what's wrong with the binary installed in dir, or null if it's the one pinned
export function libcurlBinaryProblem(dir: string, target: string, binaries = LIBCURL_BINARIES, version = LIBCURL_VERSION) {
  const installed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  if (installed !== version) {
    return `node-libcurl ${installed} is installed, and the sums are for ${version}`;
  }
  const expected = binaries[target];
  if (!expected) {
    return `no sum for ${target}`;
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'lib', 'binding', 'node_libcurl.node'))).digest('hex');
  return actual === expected ? null : `node_libcurl.node for ${target} has SHA-256 ${actual}, not ${expected}`;
}

if (require.main === module) {
  const problem = libcurlBinaryProblem(LIBCURL_DIR, `${process.platform}-${process.arch}`);
  if (problem) {
    console.error(`[verify-libcurl] ${problem}`);
    process.exit(1);
  }
  console.log('[verify-libcurl] node_libcurl.node is the one pinned');
}
