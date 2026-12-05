const path = require('node:path');

/** @type { import('@jest/types').Config.InitialOptions } */
module.exports = {
  preset: '../../jest-preset.js',
  globals: {
    'ts-jest': {
      isolatedModules: true,
    },
  },
  cache: false,
  modulePathIgnorePatterns: ['./src/network/.*/__mocks__'],
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    // ES modules only (src/__jest__/esm-to-cjs.js)
    // (either path separator: Windows paths have backslashes)
    '[\\\\/]node_modules[\\\\/]@faker-js[\\\\/]faker[\\\\/].+\\.js$': '<rootDir>/src/__jest__/esm-to-cjs.js',
  },
  transformIgnorePatterns: ['[\\\\/]node_modules[\\\\/](?!@faker-js[\\\\/]faker[\\\\/])'],
  setupFiles: ['./src/__jest__/setup.ts'],
  setupFilesAfterEnv: ['./src/__jest__/setup-after-env.ts'],
  testEnvironment: 'jsdom',
  verbose: true,
  moduleNameMapper: {
    '\\.(css|less|png|svg)$': '<rootDir>/src/__mocks__/dummy.ts',
    // a file's text, as vite gives it
    '\\?raw$': '<rootDir>/src/__mocks__/raw.ts',
    'styled-components': path.join(__dirname, '../../node_modules/styled-components'),
    // its ES module build is what jsdom's export conditions pick
    '^isomorphic-git$': path.join(__dirname, '../../node_modules/isomorphic-git/index.cjs'),
    'jsonpath-plus': path.join(__dirname, '../../node_modules/jsonpath-plus/dist/index-node-cjs.cjs'),
  },
  collectCoverage: !!process.env.CI,
  collectCoverageFrom: ['src/account/**/*.ts', 'src/common/**/*.ts', 'src/main/**/*.ts', 'src/models/**/*.ts', 'src/network/**/*.ts', 'src/sync/**/*.ts', 'src/templating/**/*.ts', 'src/utils/**/*.ts'],
  coverageThreshold: {
    global: {
      lines: 35,
    },
  },
};
