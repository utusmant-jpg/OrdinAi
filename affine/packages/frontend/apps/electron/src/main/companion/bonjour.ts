import { randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { getResponder } from '@homebridge/ciao';

import { atomicWriteTextDurable } from '../workspace-store';

/**
 * Owns the companion's LAN discovery advertisement. mDNS is best-effort:
 * advertisement failures are logged and never decide whether the authenticated
 * companion server itself may run.
 */

export type CompanionBonjourAdvertisement = {
  port: number;
  certificateFingerprint: string;
};

export type CompanionBonjourServiceOptions = {
  name: string;
  type: string;
  port: number;
  hostname: string;
  txt: Record<string, string>;
};

export type CompanionBonjourResponder = {
  createService(options: CompanionBonjourServiceOptions): {
    advertise(): Promise<void>;
    destroy(): Promise<void>;
  };
  shutdown(): Promise<void>;
};

export type CompanionBonjourControl = {
  sync(advertisement?: CompanionBonjourAdvertisement): Promise<void>;
  close(): Promise<void>;
};

type IdentityFile = {
  version: 1;
  desktopId: string;
};

function validDesktopId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}
function validAdvertisement(
  advertisement: CompanionBonjourAdvertisement
): boolean {
  return (
    Number.isInteger(advertisement.port) &&
    advertisement.port >= 1024 &&
    advertisement.port <= 65535 &&
    /^[0-9a-f]{64}$/.test(advertisement.certificateFingerprint)
  );
}
function defaultResponderFactory(): CompanionBonjourResponder {
  return getResponder() as unknown as CompanionBonjourResponder;
}

export class CompanionBonjourAdvertiser implements CompanionBonjourControl {
  private queue: Promise<unknown> = Promise.resolve();
  private responder?: CompanionBonjourResponder;
  private service?: {
    advertise(): Promise<void>;
    destroy(): Promise<void>;
  };
  private activeKey?: string;
  private cachedDesktopId?: string;

  constructor(
    private readonly identityFile: string,
    private readonly responderFactory: () => CompanionBonjourResponder = defaultResponderFactory
  ) {}

  private mutate<T>(operation: () => T | Promise<T>) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }

  private async desktopId() {
    if (this.cachedDesktopId) return this.cachedDesktopId;
    await mkdir(path.dirname(this.identityFile), {
      recursive: true,
      mode: 0o700,
    });
    try {
      const stored: unknown = JSON.parse(
        await readFile(this.identityFile, 'utf8')
      ) as IdentityFile;
      if (
        stored &&
        typeof stored === 'object' &&
        (stored as IdentityFile).version === 1 &&
        validDesktopId((stored as IdentityFile).desktopId)
      ) {
        this.cachedDesktopId = (stored as IdentityFile).desktopId;
        return this.cachedDesktopId;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT')
        console.error('Could not read the companion discovery identity', error);
    }
    const identity: IdentityFile = {
      version: 1,
      desktopId: randomBytes(16).toString('hex'),
    };
    await atomicWriteTextDurable(this.identityFile, JSON.stringify(identity));
    this.cachedDesktopId = identity.desktopId;
    return identity.desktopId;
  }

  private async stopLocked() {
    const service = this.service;
    const responder = this.responder;
    this.service = undefined;
    this.responder = undefined;
    this.activeKey = undefined;
    if (service) {
      await service.destroy().catch(error => {
        console.error('Could not stop the companion Bonjour service', error);
      });
    }
    if (responder) {
      await responder.shutdown().catch(error => {
        console.error('Could not close the companion Bonjour responder', error);
      });
    }
  }

  sync(advertisement?: CompanionBonjourAdvertisement) {
    return this.mutate(async () => {
      if (!advertisement) {
        await this.stopLocked();
        return;
      }
      try {
        if (!validAdvertisement(advertisement))
          throw new Error('Invalid companion Bonjour advertisement.');
        const desktopId = await this.desktopId();
        const key = [
          desktopId,
          advertisement.port,
          advertisement.certificateFingerprint,
        ].join(':');
        if (this.activeKey === key) return;
        await this.stopLocked();

        const responder = this.responderFactory();
        let service:
          | {
              advertise(): Promise<void>;
              destroy(): Promise<void>;
            }
          | undefined;
        try {
          service = responder.createService({
            name: 'Ordin Companion ' + desktopId.slice(0, 8),
            type: 'ordin-companion',
            port: advertisement.port,
            hostname: 'ordin-companion-' + desktopId,
            txt: {
              v: '1',
              id: desktopId,
              cf: advertisement.certificateFingerprint,
            },
          });
        } catch (error) {
          await responder.shutdown().catch(() => {});
          throw error;
        }
        this.responder = responder;
        this.service = service;
        this.activeKey = key;
        void Promise.resolve()
          .then(() => service.advertise())
          .catch(error => {
            if (this.service !== service) return;
            console.error(
              'Could not advertise the Ordin companion over Bonjour',
              error
            );
            void this.mutate(async () => {
              if (this.service !== service) return;
              this.service = undefined;
              this.responder = undefined;
              this.activeKey = undefined;
              await service.destroy().catch(() => {});
              await responder.shutdown().catch(() => {});
            }).catch(() => {});
          });
      } catch (error) {
        console.error(
          'Could not advertise the Ordin companion over Bonjour',
          error
        );
      }
    });
  }

  close() {
    return this.mutate(() => this.stopLocked());
  }
}
