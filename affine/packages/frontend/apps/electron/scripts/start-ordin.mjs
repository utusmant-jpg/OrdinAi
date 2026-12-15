import { spawn } from 'node:child_process';

import { ordinExecutable } from './windows-output.mjs';

const app = spawn(ordinExecutable, { stdio: 'inherit', windowsHide: false });
app.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
app.on('exit', code => {
  process.exitCode = code ?? 1;
});
