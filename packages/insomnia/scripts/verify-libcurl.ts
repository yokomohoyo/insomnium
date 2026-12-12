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

export const LIBCURL_VERSION = '5.2.0-insomnium.6';
// for Electron 45.0, by process.platform-process.arch
export const LIBCURL_BINARIES: Record<string, string> = {
  'darwin-arm64': '2ed1f953557e80e01ea195314c7af4681741919b8abe933a73af9b5f78fb11d7',
  'darwin-x64': '946edae7e563109846276916bfd0765771b367d1b08b7dd2ad9a627909836fff',
  'linux-arm64': '9aaf668a0ae628a7eb30f993b5b0cde883a56fb7ecd8a385285ba60f4e9efcc2',
  'linux-x64': '02c856fa301e39045265eddde8a2bc6f02951931549e9faadacb84f3dbb777d3',
  'win32-arm64': '0de4acd4a7094ea870984ac420748c4cf037ecc45d9c508232f50fef6e7f9157',
  'win32-x64': '5a8e5cf160cb0af66bf32db49a5514113a2476bbd23380ad1339f4d1f8ba5c19',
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
