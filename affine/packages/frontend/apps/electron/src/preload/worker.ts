import { ipcRenderer } from 'electron';

export function listenWorkerApis() {
  ipcRenderer.on('worker-connect', (ev, data) => {
    const portForRenderer = ev.ports[0];

    if (document.readyState === 'complete') {
      window.postMessage(
        {
          type: 'electron:worker-connect',
          portId: data.portId,
        },
        '*',
        [portForRenderer]
      );
    } else {
      window.addEventListener('load', () => {
        window.postMessage(
          {
            type: 'electron:worker-connect',
            portId: data.portId,
          },
          '*',
          [portForRenderer]
        );
      });
    }
  });
}
