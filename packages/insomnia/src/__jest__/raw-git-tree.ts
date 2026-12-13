import * as git from 'isomorphic-git';

// Writes a tree object byte for byte, for tests that need one git.writeTree
// refuses to make: since 1.45, isomorphic-git rejects entry names holding '/'
// or '\', or spelling '.', '..' or '.git', on write as well as on read. Such
// trees still reach the app from a remote or an old stash, so the tests that
// check how it copes build them this way.
export const writeRawTree = (
  opts: { fs: git.CallbackFsClient | git.PromiseFsClient; gitdir?: string; dir?: string },
  entries: { mode: string; path: string; oid: string }[],
) => git.writeObject({
  ...opts,
  type: 'tree',
  format: 'content',
  object: Buffer.concat(entries.flatMap(({ mode, path, oid }) => [
    Buffer.from(`${mode.replace(/^0+/, '')} ${path}\0`),
    Buffer.from(oid, 'hex'),
  ])),
});
