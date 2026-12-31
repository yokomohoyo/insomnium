import { afterEach, describe, expect, it, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import YAML from 'yaml';

import { version } from '../../../package.json';
import { bugReportUrl, feedbackUrl } from '../feedback';

const TEMPLATES = path.join(__dirname, '../../../../../.github/ISSUE_TEMPLATE');

interface Field {
  type: string;
  id?: string;
  attributes: { label?: string; description?: string; value?: string };
  validations?: { required?: boolean };
}
const readForm = (file: string) => YAML.parse(fs.readFileSync(path.join(TEMPLATES, file), 'utf8')) as { name: string; description: string; labels?: string[]; body: Field[] };

const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { configurable: true, value });

describe('the links to the forms', () => {
  const { platform } = process;
  afterEach(() => {
    setPlatform(platform);
    jest.restoreAllMocks();
  });

  for (const [name, link, file] of [['feedback', feedbackUrl, 'feedback.yml'], ['bug', bugReportUrl, 'bug_report.yml']] as const) {
    it(`the ${name} link fills in the version and the system, and nothing else`, () => {
      const url = new URL(link());
      expect(url.origin + url.pathname).toBe('https://github.com/yokomohoyo/insomnium/issues/new');
      expect([...url.searchParams.keys()]).toEqual(['template', 'version', 'system']);
      expect(url.searchParams.get('template')).toBe(file);
      expect(url.searchParams.get('version')).toBe(version);
      const inputs = readForm(file).body.filter(field => field.type === 'input').map(field => field.id);
      expect(inputs).toEqual(['version', 'system']);
    });

    it(`the ${name} form is one GitHub takes`, () => {
      const form = readForm(file);
      expect(form.name).toBeTruthy();
      expect(form.description).toBeTruthy();
      // the repository's labels: GitHub drops others without a word
      expect(['bug', 'enhancement', 'question']).toEqual(expect.arrayContaining(form.labels || []));
      const fields = form.body.filter(field => field.type !== 'markdown');
      expect(fields.length).toBeGreaterThan(0);
      for (const field of form.body) {
        expect(['markdown', 'input', 'textarea']).toContain(field.type);
        expect(field.type === 'markdown' ? field.attributes.value : field.attributes.label).toBeTruthy();
      }
      const ids = fields.map(field => field.id);
      expect(ids.every(id => /^[\w-]+$/.test(id || ''))).toBe(true);
      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(fields.map(field => field.attributes.label)).size).toBe(fields.length);
    });
  }

  it('names the system as its user knows it', () => {
    const system = () => new URL(feedbackUrl()).searchParams.get('system');
    jest.spyOn(os, 'release').mockReturnValue('10.0.26100');
    jest.spyOn(os, 'version').mockReturnValue('Windows 11 Pro');
    setPlatform('win32');
    expect(system()).toBe('Windows 11 Pro (10.0.26100)');
    jest.spyOn(os, 'release').mockReturnValue('6.8.0-45-generic');
    jest.spyOn(os, 'type').mockReturnValue('Linux');
    setPlatform('linux');
    expect(system()).toBe('Linux 6.8.0-45-generic');
    setPlatform('darwin');
    const electron = process as { getSystemVersion?: () => string };
    electron.getSystemVersion = () => '15.2';
    expect(system()).toBe('macOS 15.2');
    delete electron.getSystemVersion;
  });
});
