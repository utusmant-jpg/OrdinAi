import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { app } from 'electron';

const name = 'Ordin';
const override = app.commandLine.getSwitchValue('user-data-dir');
const directory = override
  ? path.resolve(override)
  : path.join(app.getPath('appData'), name);
mkdirSync(directory, { recursive: true });
app.setName(name);
app.setPath('userData', directory);
app.setPath('sessionData', directory);
if (process.platform === 'win32') app.setAppUserModelId('org.ordin.desktop');
