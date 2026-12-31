import os from 'os';

import { getAppVersion, isMac, isWindows } from './constants';

const NEW_ISSUE = 'https://github.com/yokomohoyo/insomnium/issues/new';

// the system's name and version, as its user knows them
function systemVersion() {
  if (isMac()) {
    // Electron's: os.release() is the kernel's version
    return `macOS ${process.getSystemVersion?.() || os.release()}`;
  }
  // os.version() says Windows 11, whose release is still a 10
  return isWindows() ? `${os.version()} (${os.release()})` : `${os.type()} ${os.release()}`;
}

// A form of .github/ISSUE_TEMPLATE, opened in the browser. Only these two of
// its fields are filled in, by their ids: nothing else goes in the link.
const form = (template: string) => {
  const url = new URL(NEW_ISSUE);
  url.search = new URLSearchParams({ template, version: getAppVersion(), system: systemVersion() }).toString();
  return url.href;
};

export const feedbackUrl = () => form('feedback.yml');
export const bugReportUrl = () => form('bug_report.yml');
