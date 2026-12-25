import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { execFile, execFileSync } from 'child_process';
import * as electron from 'electron';
import { EventEmitter } from 'events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';

import installPlugin, { containsYarnErrors, installPluginFromFile, pluginInstallOptions, yarnProcess } from '../main/install-plugin';

// Output captured from bin/yarn-standalone.js (yarn 1.15.2) run with the same
// arguments install-plugin.ts uses.

// `add insomnia-plugin-request`: exit code 0
const ADD_DEPRECATED_STDOUT =
  'yarn add v1.15.2\n' +
  'info No lockfile found.\n' +
  '[1/4] Resolving packages...\n' +
  '[2/4] Fetching packages...\n' +
  '[3/4] Linking dependencies...\n' +
  '[4/4] Building fresh packages...\n' +
  'success Saved 6 new dependencies.\n' +
  'Done in 0.45s.\n';
const ADD_DEPRECATED_STDERR =
  'warning insomnia-plugin-request@3.6.0: Package no longer supported. Use at your own risk.\n' +
  'warning insomnia-plugin-request > insomnia-cookies@3.6.0: Package no longer supported. Use at your own risk.\n' +
  'warning insomnia-plugin-request > insomnia-url@3.6.0: Package no longer supported. Use at your own risk.\n';

// `add react-dom@18.3.1`: exit code 0
const ADD_PEER_STDERR = 'warning " > react-dom@18.3.1" has unmet peer dependency "react@^18.3.1".\n';

// `info insomnia-plugin-request --json` from a directory whose package.json has no license: exit code 0
const INFO_LICENSE_STDERR = '{"type":"warning","data":"package.json: No license field"}\n';

// `info insomnia-plugin-does-not-exist-zzz --json`: exit code 0, empty stdout
const INFO_NOT_FOUND_STDERR = '{"type":"error","data":"Received invalid response from npm."}\n';

// `add insomnia-plugin-request@99.0.0`: exit code 1
const ADD_BAD_VERSION_STDOUT =
  'yarn add v1.15.2\n' +
  'info No lockfile found.\n' +
  '[1/4] Resolving packages...\n' +
  'info Visit https://yarnpkg.com/en/docs/cli/add for documentation about this command.\n';
const ADD_BAD_VERSION_STDERR = 'error Couldn\'t find any versions for "insomnia-plugin-request" that matches "99.0.0"\n';

// `add insomnia-plugin-does-not-exist-zzz`: exit code 1
const ADD_NOT_FOUND_STDERR = 'error An unexpected error occurred: "https://registry.yarnpkg.com/insomnia-plugin-does-not-exist-zzz: Not found".\n';

// `add insomnia-plugin-jq`: exit code 127 (a dependency's install script needs npm)
const ADD_SCRIPT_FAILED_STDERR =
  'warning insomnia-plugin-jq > node-jq > tempfile > uuid@3.4.0: uuid@10 and below is no longer supported.\n' +
  'error /tmp/insomnia-plugin-jq-HYwr/node-jq: Command failed.\n' +
  'Exit code: 127\n' +
  'Command: npm run install-binary\n' +
  'Arguments: \n' +
  'Directory: /tmp/insomnia-plugin-jq-HYwr/node-jq\n' +
  'Output:\n' +
  '/bin/sh: 1: npm: not found\n';

// Format node uses for process warnings that aren't silenced by --no-deprecation
const NODE_WARNING_STDERR = '(node:4242) Warning: Setting the NODE_TLS_REJECT_UNAUTHORIZED environment variable to \'0\' makes TLS connections and HTTPS requests insecure by disabling certificate verification.\n';

const PLUGIN_INFO = JSON.stringify({
  type: 'inspect',
  data: {
    name: 'insomnia-plugin-request',
    version: '3.6.0',
    insomnia: { name: 'request', unlisted: true },
    dist: {
      shasum: '557860fa57b40366349c276216104b08923bc9b5',
      tarball: 'https://registry.npmjs.org/insomnia-plugin-request/-/insomnia-plugin-request-3.6.0.tgz',
    },
  },
}) + '\n';

describe('install.js', () => {
  describe('containsYarnErrors', () => {
    it('should return false and log each line when stderr only contains warnings', () => {
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const stderr = ADD_DEPRECATED_STDERR + ADD_PEER_STDERR + INFO_LICENSE_STDERR + NODE_WARNING_STDERR;
      expect(containsYarnErrors(stderr)).toBe(false);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(6);
    });

    it('should return true when stderr contains a warning and an error', () => {
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const stderr = ADD_DEPRECATED_STDERR.replace(/\n/g, '\r\n') + ADD_BAD_VERSION_STDERR;
      expect(containsYarnErrors(stderr)).toBe(true);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(3);
    });

    it('should return true for yarn errors', () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      expect(containsYarnErrors(ADD_BAD_VERSION_STDERR)).toBe(true);
      expect(containsYarnErrors(ADD_NOT_FOUND_STDERR)).toBe(true);
      expect(containsYarnErrors(INFO_NOT_FOUND_STDERR)).toBe(true);
    });

    it('should not log the rest of a multi-line error as warnings', () => {
      const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      expect(containsYarnErrors(ADD_SCRIPT_FAILED_STDERR)).toBe(true);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/^warning insomnia-plugin-jq > /));
    });

    it('should return false for empty stderr', () => {
      expect(containsYarnErrors('')).toBe(false);
    });
  });

  describe('installPlugin', () => {
    interface YarnResult {
      exitCode: number;
      stdout: string;
      stderr: string;
    }

    let dataPath: string;
    let info: YarnResult;
    let add: YarnResult;

    beforeEach(() => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      dataPath = mkdtempSync(path.join(os.tmpdir(), 'insomnia-install-plugin-'));
      process.env['INSOMNIA_DATA_PATH'] = dataPath;
      electron.app.getAppPath = () => '/app';
      info = { exitCode: 0, stdout: PLUGIN_INFO, stderr: '' };
      add = { exitCode: 0, stdout: ADD_DEPRECATED_STDOUT, stderr: '' };

      // Replays the yarn output and, when the add succeeded, lays out the modules folder like yarn does
      jest.spyOn(yarnProcess, 'run').mockImplementation(((args: string[], options: { cwd?: string }, callback: (...args: any[]) => void) => {
        const result = args.includes('info') ? info : add;
        if (args.includes('add') && result.stdout.includes('success') && options.cwd) {
          mkdirSync(path.join(options.cwd, 'insomnia-plugin-request'));
          writeFileSync(path.join(options.cwd, 'insomnia-plugin-request', 'package.json'), '{}');
          mkdirSync(path.join(options.cwd, 'tough-cookie'));
        }
        const err = result.exitCode ? Object.assign(new Error(`Command failed\n${result.stderr}`), { code: result.exitCode }) : null;
        callback(err, result.stdout, result.stderr);
      }) as any);
    });

    afterEach(() => {
      delete process.env['INSOMNIA_DATA_PATH'];
      rmSync(dataPath, { recursive: true, force: true });
      jest.restoreAllMocks();
    });

    it('should install a plugin when yarn prints deprecation warnings', async () => {
      add.stderr = ADD_DEPRECATED_STDERR;
      await expect(installPlugin('insomnia-plugin-request')).resolves.toBe('insomnia-plugin-request');
      const pluginDir = path.join(dataPath, 'plugins', 'insomnia-plugin-request');
      expect(existsSync(path.join(pluginDir, 'package.json'))).toBe(true);
      expect(existsSync(path.join(pluginDir, 'node_modules', 'tough-cookie'))).toBe(true);
      expect(console.warn).toHaveBeenCalledWith(expect.any(String), 'warning insomnia-plugin-request@3.6.0: Package no longer supported. Use at your own risk.');
    });

    it('should install a plugin when yarn prints peer dependency and node warnings', async () => {
      add.stderr = ADD_PEER_STDERR + NODE_WARNING_STDERR;
      await expect(installPlugin('insomnia-plugin-request')).resolves.toBe('insomnia-plugin-request');
    });

    it('should install a plugin when yarn info prints a warning', async () => {
      info.stderr = INFO_LICENSE_STDERR;
      await expect(installPlugin('insomnia-plugin-request')).resolves.toBe('insomnia-plugin-request');
    });

    it('should report a package that does not exist', async () => {
      info = { exitCode: 0, stdout: '', stderr: INFO_NOT_FOUND_STDERR };
      await expect(installPlugin('insomnia-plugin-does-not-exist-zzz')).rejects.toThrow('Received invalid response from npm.');
    });

    it('should report a version that does not exist', async () => {
      add = { exitCode: 1, stdout: ADD_BAD_VERSION_STDOUT, stderr: ADD_BAD_VERSION_STDERR };
      await expect(installPlugin('insomnia-plugin-request@99.0.0')).rejects.toThrow('Couldn\'t find any versions for "insomnia-plugin-request"');
    });

    it('should report a yarn error even when yarn exits successfully', async () => {
      add.stderr = ADD_DEPRECATED_STDERR + ADD_NOT_FOUND_STDERR;
      await expect(installPlugin('insomnia-plugin-request')).rejects.toThrow('Yarn error');
    });

    it('should install a plugin when electron exits non-zero after yarn succeeded', async () => {
      add = { exitCode: 1, stdout: ADD_DEPRECATED_STDOUT, stderr: ADD_DEPRECATED_STDERR };
      await expect(installPlugin('insomnia-plugin-request')).resolves.toBe('insomnia-plugin-request');
    });

    it("should install without running the packages' install scripts", async () => {
      await installPlugin('insomnia-plugin-request');

      const addArgs = jest.mocked(yarnProcess.run).mock.calls.map(call => call[0]).find(args => args.includes('add'));
      expect(addArgs).toContain('--ignore-scripts');
    });

    it('should look up and install from the registry, through the proxy, it is given', async () => {
      await installPlugin('insomnia-plugin-request', { registry: 'https://npm.example.com', proxy: 'http://proxy.example.com:3128' });

      const calls = jest.mocked(yarnProcess.run).mock.calls.map(call => call[0]);
      expect(calls).toHaveLength(2);
      for (const args of calls) {
        expect(args).toEqual(expect.arrayContaining(['--registry', 'https://npm.example.com', '--proxy', 'http://proxy.example.com:3128', '--https-proxy', 'http://proxy.example.com:3128']));
      }
    });
  });

  describe('installPluginFromFile', () => {
    let dataPath: string;
    let tarball: string;
    let packageJson: object;

    beforeEach(() => {
      jest.spyOn(console, 'log').mockImplementation(() => {});
      dataPath = mkdtempSync(path.join(os.tmpdir(), 'insomnia-install-plugin-'));
      process.env['INSOMNIA_DATA_PATH'] = dataPath;
      electron.app.getAppPath = () => '/app';
      tarball = path.join(dataPath, 'insomnia-plugin-local-1.0.0.tgz');
      writeFileSync(tarball, '');
      packageJson = { name: 'insomnia-plugin-local', version: '1.0.0', insomnia: { name: 'local' } };

      // yarn add file:…tgz, laid out as yarn does: the package, its dependencies, and it in package.json
      jest.spyOn(yarnProcess, 'run').mockImplementation(((args: string[], options: { cwd: string }, callback: (...args: any[]) => void) => {
        mkdirSync(path.join(options.cwd, 'insomnia-plugin-local'));
        writeFileSync(path.join(options.cwd, 'insomnia-plugin-local', 'package.json'), JSON.stringify(packageJson));
        mkdirSync(path.join(options.cwd, 'left-pad'));
        writeFileSync(path.join(options.cwd, 'package.json'), JSON.stringify({ dependencies: { 'insomnia-plugin-local': args[1] } }));
        callback(null, ADD_DEPRECATED_STDOUT, '');
      }) as any);
    });

    afterEach(() => {
      delete process.env['INSOMNIA_DATA_PATH'];
      rmSync(dataPath, { recursive: true, force: true });
      jest.restoreAllMocks();
    });

    it('should install a plugin from a package tarball, without looking it up', async () => {
      await expect(installPluginFromFile(tarball, { registry: 'https://npm.example.com' })).resolves.toBe('insomnia-plugin-local');

      const pluginDir = path.join(dataPath, 'plugins', 'insomnia-plugin-local');
      expect(existsSync(path.join(pluginDir, 'package.json'))).toBe(true);
      expect(existsSync(path.join(pluginDir, 'node_modules', 'left-pad'))).toBe(true);
      const [[args]] = jest.mocked(yarnProcess.run).mock.calls;
      // a copy of it, with a path yarn hasn't cached
      expect(args.slice(0, 2)).toEqual(['add', expect.stringMatching(/^file:.*plugin\.tgz$/)]);
      expect(args[1]).not.toBe(`file:${tarball}`);
      expect(args).toEqual(expect.arrayContaining(['--registry', 'https://npm.example.com', '--ignore-scripts']));
    });

    it('should leave nothing in the temp folder, installed or not', async () => {
      const temp = path.join(dataPath, 'temp');
      mkdirSync(temp);
      jest.spyOn(electron.app, 'getPath').mockReturnValue(temp);
      await installPluginFromFile(tarball);
      packageJson = { name: 'left-pad', version: '1.0.0' };
      await expect(installPluginFromFile(tarball)).rejects.toThrow('isn\'t a plugin');
      expect(readdirSync(temp)).toEqual([]);
    });

    it('should install a tarball built again at the same path, not the one yarn cached', async () => {
      // the app's own yarn, offline
      jest.mocked(yarnProcess.run).mockImplementation(((args: string[], { cwd }: { cwd: string }, callback: (...args: any[]) => void) => {
        execFile(process.execPath, ['--no-deprecation', path.resolve(__dirname, '../../bin/yarn-standalone.js'), ...args, '--offline'],
          { cwd, env: { ...process.env, YARN_CACHE_FOLDER: path.join(dataPath, 'cache') } }, callback);
      }) as any);
      const build = (code: string) => {
        mkdirSync(path.join(dataPath, 'package'), { recursive: true });
        writeFileSync(path.join(dataPath, 'package', 'package.json'), JSON.stringify(packageJson));
        writeFileSync(path.join(dataPath, 'package', 'index.js'), code);
        execFileSync('tar', ['-czf', path.basename(tarball), 'package'], { cwd: dataPath });
      };
      for (const code of ['first', 'second']) {
        build(code);
        await installPluginFromFile(tarball);
        expect(readFileSync(path.join(dataPath, 'plugins', 'insomnia-plugin-local', 'index.js'), 'utf8')).toBe(code);
      }
    }, 60_000);

    it('should refuse a package that is not a plugin, and a file that is not a tarball', async () => {
      packageJson = { name: 'left-pad', version: '1.0.0' };
      await expect(installPluginFromFile(tarball)).rejects.toThrow('isn\'t a plugin: its package.json has no "insomnia" key');
      expect(existsSync(path.join(dataPath, 'plugins', 'left-pad'))).toBe(false);

      writeFileSync(path.join(dataPath, 'plugin.zip'), '');
      await expect(installPluginFromFile(path.join(dataPath, 'plugin.zip'))).rejects.toThrow('plugin.zip isn\'t a package tarball (.tgz)');
    });
  });

  describe('pluginInstallOptions', () => {
    const settings = { pluginRegistry: '', proxyEnabled: false, httpProxy: '', httpsProxy: '', noProxy: '', useSystemProxy: false };

    it('should use the registry and proxy from Preferences', async () => {
      expect(await pluginInstallOptions(settings)).toEqual({});
      expect(await pluginInstallOptions({ ...settings, pluginRegistry: ' https://npm.example.com/ ', proxyEnabled: true, httpsProxy: 'proxy.example.com:3128' }))
        .toEqual({ registry: 'https://npm.example.com', proxy: 'http://proxy.example.com:3128' });
      // the bypass list applies to the registry
      expect(await pluginInstallOptions({ ...settings, pluginRegistry: 'https://npm.example.com', proxyEnabled: true, httpsProxy: 'proxy.example.com:3128', noProxy: 'example.com' }))
        .toEqual({ registry: 'https://npm.example.com' });
    });

    it('should use the environment proxy when asked to use the system one', async () => {
      expect(await pluginInstallOptions({ ...settings, useSystemProxy: true }, { HTTPS_PROXY: 'http://corp-proxy:8080' })).toEqual({ proxy: 'http://corp-proxy:8080' });
    });

    it('should go direct rather than through a proxy yarn cannot use', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await pluginInstallOptions({ ...settings, proxyEnabled: true, httpsProxy: 'socks5://proxy.example.com:1080' })).toEqual({});
    });

    it('should refuse a registry that is not a web address', async () => {
      await expect(pluginInstallOptions({ ...settings, pluginRegistry: 'file:///etc' })).rejects.toThrow('The plugin registry has to be an http:// or https:// address');
      await expect(pluginInstallOptions({ ...settings, pluginRegistry: 'npm.example.com' })).rejects.toThrow('has to be an http:// or https:// address');
    });
  });

  describe('yarnProcess', () => {
    it('runs yarn in a utility process, not the app run as Node, with its output and exit code', async () => {
      electron.app.getAppPath = () => '/app';
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: jest.fn() });
      jest.mocked(electron.utilityProcess.fork).mockReturnValue(child as any);

      const result = new Promise(resolve => yarnProcess.run(['info', 'insomnia-plugin-request', '--json'], { timeout: 60_000, cwd: '/tmp/plugin', env: { NODE_ENV: 'production' } }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
      child.stdout.end(PLUGIN_INFO);
      child.stderr.end(INFO_LICENSE_STDERR);
      child.emit('exit', 1);

      expect(await result).toMatchObject({ err: { code: 1 }, stdout: PLUGIN_INFO, stderr: INFO_LICENSE_STDERR });
      expect(electron.utilityProcess.fork).toHaveBeenCalledWith(
        expect.stringMatching(/bin[\\/]yarn-standalone\.js$/),
        ['info', 'insomnia-plugin-request', '--json'],
        expect.objectContaining({ execArgv: ['--no-deprecation'], cwd: '/tmp/plugin', env: { NODE_ENV: 'production' }, stdio: 'pipe' }),
      );
    });
  });
});
