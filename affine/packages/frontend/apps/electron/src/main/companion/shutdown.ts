type BeforeQuitEvent = {
  preventDefault(): void;
};

type ShutdownApp = {
  on(event: 'before-quit', listener: (event: BeforeQuitEvent) => void): unknown;
  quit(): void;
};

export function registerCompanionShutdown(
  app: ShutdownApp,
  closeCompanion: () => Promise<void>
) {
  let closing = false;
  let allowQuit = false;
  app.on('before-quit', event => {
    if (allowQuit) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void closeCompanion()
      .catch(error => {
        console.error('Could not close the Ordin companion cleanly', error);
      })
      .finally(() => {
        allowQuit = true;
        app.quit();
      });
  });
}
