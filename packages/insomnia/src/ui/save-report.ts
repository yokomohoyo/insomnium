import fs from 'fs';

import { showError } from './components/modals';

/** Asks where to save a report and writes it there, saying so when it can't be written */
export const saveReport = async ({ title, defaultPath }: { title: string; defaultPath: string }, contents: () => string) => {
  const { canceled, filePath } = await window.dialog.showSaveDialog({ title, buttonLabel: 'Save', defaultPath });
  if (canceled || !filePath) {
    return;
  }
  try {
    await fs.promises.writeFile(filePath, contents());
  } catch (err) {
    showError({ title: 'Save Failed', message: `Failed to save to ${filePath}: ${err.message}`, error: err });
  }
};
