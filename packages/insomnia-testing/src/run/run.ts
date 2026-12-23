import chai from 'chai';
import { mkdtempSync, rm, writeFileSync } from 'fs';
import Mocha, { type Reporter, type ReporterConstructor } from 'mocha';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

import type { TestResults } from './entities';
import { type InsomniaOptions, Insomnium } from './insomnia';
import { JavaScriptReporter } from './javascript-reporter';

// declare var insomnia: Insomnium;
const runInternal = async <TReturn, TNetworkResponse>(
  testSrc: string | string[],
  options: InsomniaOptions<TNetworkResponse>,
  reporter: Reporter | ReporterConstructor = 'spec',
  extractResult: (runner: Mocha.Runner) => TReturn,
) => new Promise<TReturn>((resolve, reject) => {
  const { bail, keepFile, testFilter } = options;

  // Add global `insomnia` helper.
  // This is the only way to add new globals to the Mocha environment as far as I can tell
  // @ts-expect-error -- global hack
  global.insomnia = new Insomnium(options);
  // @ts-expect-error -- global hack
  global.chai = chai;

  const mocha: Mocha = new Mocha({
    //       ms   * sec * min
    timeout: 1000 * 60  * 1,
    globals: ['insomnia', 'chai'],
    bail,
    reporter,
    fgrep: testFilter,
  });

  const sources = Array.isArray(testSrc) ? testSrc : [testSrc];
  sources.forEach(source => {
    mocha.addFile(writeTempFile(source));
  });

  try {
    const runner = mocha.run(() => {
      resolve(extractResult(runner));

      // Remove global since we don't need it anymore
      // @ts-expect-error -- global hack
      delete global.insomnia;
      // @ts-expect-error -- global hack
      delete global.chai;

      if (keepFile && mocha.files.length) {
        console.log(`Test files: ${JSON.stringify(mocha.files)}.`);
        return;
      }

      // Clean up temp files
      mocha.files.forEach(file => {
        rm(dirname(file), { recursive: true, force: true }, err => {
          if (err) {
            console.log('Failed to clean up test file', file, err);
          }
        });
      });
    });
  } catch (err) {
    // the test file didn't load: nothing ran, so tidy up here
    // @ts-expect-error -- global hack
    delete global.insomnia;
    // @ts-expect-error -- global hack
    delete global.chai;
    if (!keepFile) {
      mocha.files.forEach(file => rm(dirname(file), { recursive: true, force: true }, () => {}));
    }
    reject(err);
  }
});

/**
 * Copy test to tmp dir and return the file path
 */
const writeTempFile = (sourceCode: string) => {
  // mkdtempSync: atomic, unguessable name — avoids tmp symlink races.
  const dir = mkdtempSync(join(tmpdir(), 'insomnia-testing-'));
  const path = join(dir, 'test.ts');
  writeFileSync(path, sourceCode);
  return path;
};

// the run before, done or not: they share the insomnia global, so a run waits for it
let previous: Promise<unknown> = Promise.resolve();

/**
 * Run a test file using Mocha and returns JS results
 */
export const runTests = async <TNetworkResponse>(
  testSrc: string | string[],
  options: InsomniaOptions<TNetworkResponse>,
) => {
  const run = previous.then(() => runInternal(
    testSrc,
    options,
    JavaScriptReporter,
    // @ts-expect-error the `testResults` property is added onto the runner by the JavascriptReporter
    runner => runner.testResults as TestResults,
  ));
  previous = run.catch(() => {});
  return run;
};
