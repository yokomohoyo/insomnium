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

export const LIBCURL_VERSION = '5.2.0-insomnium.2';
// for Electron 45.0, by process.platform-process.arch
export const LIBCURL_BINARIES: Record<string, string> = {
  'darwin-arm64': '6e521e1c6f495d34814fe5099f3a8b281390e09ea0d4532b86b4d06dc6013e45',
  'darwin-x64': 'f1d0af0d87d5a31b1329d68e80c3025cffa92f544317ce196d8c143d71d9d107',
  'linux-x64': 'f32f12848f925c08bddfe1228e876fc5a8c2c812b1ed90d87a9193c0c8cba1c8',
  'win32-x64': 'c163a947903561828ce32238d8a7c56f8f3b5ea67a73bd282b7594895102c087',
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
