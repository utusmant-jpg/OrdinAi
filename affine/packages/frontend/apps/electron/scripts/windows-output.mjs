import { fileURLToPath } from 'node:url';

export const ordinExecutable = fileURLToPath(
  new URL(
    '../out/Ordin-' +
      process.platform +
      '-' +
      process.arch +
      (process.platform === 'win32'
        ? '/Ordin.exe'
        : process.platform === 'darwin'
          ? '/Ordin.app/Contents/MacOS/Ordin'
          : '/Ordin'),
    import.meta.url
  )
);
