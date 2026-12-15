import { mkdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { WebContents } from 'electron';

import type { CompanionStatus } from '../../shared/ordin-companion';
import type { ModelResult, ModelSettings } from '../../shared/ordin-models';
import type { PresentationWindowState } from '../../shared/ordin-presentation';
import { DiscoveryStore } from '../discovery/store';
import {
  atomicWriteTextDurable,
  WorkspaceSnapshotStore,
} from '../workspace-store';
import { CompanionPhoneActivityStore } from './activity';
import { CompanionArtifactStore } from './artifacts';
import {
  type CompanionBonjourAdvertisement,
  CompanionBonjourAdvertiser,
  type CompanionBonjourControl,
} from './bonjour';
import { CompanionCaptureUploadStore } from './capture-uploads';
import { loadOrCreateCompanionCertificate } from './certificate';
import {
  CannedCompanionCommandExecutor,
  type CompanionCommand,
  type CompanionCommandExecutionContext,
  type CompanionCommandExecutor,
  type CompanionCommandOutput,
  SnapshotCompanionCommandExecutor,
} from './command-executor';
import { CompanionDeviceStore } from './device-store';
import { CompanionIdempotencyStore } from './idempotency-store';
import { CompanionPresenceStore } from './presence';
import { RendererCompanionCommandExecutor } from './renderer-executor';
import { CompanionRunStore } from './run-store';
import { OrdinCompanionServer } from './server';

type CompanionSettings = {
  version: 1;
  enabled: boolean;
  port?: number;
};

function desktopName() {
  const host = os
    .hostname()
    .replace(/[\r\n]/g, '')
    .trim()
    .slice(0, 120);
  return host || 'Ordin desktop';
}
function validSettings(value: unknown): value is CompanionSettings {
  const row = value as CompanionSettings;
  return (
    !!row &&
    typeof row === 'object' &&
    row.version === 1 &&
    typeof row.enabled === 'boolean' &&
    (row.port === undefined ||
      (Number.isInteger(row.port) && row.port >= 1024 && row.port <= 65535))
  );
}
class CoordinatedCompanionCommandExecutor implements CompanionCommandExecutor {
  private tail: Promise<void> = Promise.resolve();
  constructor(
    private readonly renderer: RendererCompanionCommandExecutor,
    private readonly durable: SnapshotCompanionCommandExecutor
  ) {}
  execute(
    command: CompanionCommand,
    context?: CompanionCommandExecutionContext
  ): Promise<CompanionCommandOutput> {
    const result = this.tail.then(() =>
      (this.renderer.available() ? this.renderer : this.durable).execute(
        command,
        context
      )
    );
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }
}

export class OrdinCompanionService {
  private server?: OrdinCompanionServer;
  private presence?: CompanionPresenceStore;
  private bonjour?: CompanionBonjourControl;
  private certificateFingerprint?: string;
  private activityStore?: CompanionPhoneActivityStore;
  private enabled = false;
  private port?: number;
  private starting?: Promise<void>;
  private lifecycle: Promise<void> = Promise.resolve();
  constructor(
    private readonly options: {
      userDataDirectory: string;
      appVersion: string;
      workspaceWindow?: () => WebContents | undefined;
      discovery?: DiscoveryStore;
      modelSettings?: () => Promise<ModelResult<ModelSettings>>;
      presentation?: () => PresentationWindowState;
      createBonjourAdvertiser?: (
        identityFile: string
      ) => CompanionBonjourControl;
    }
  ) {}
  private companionDirectory() {
    return path.join(this.options.userDataDirectory, 'companion');
  }
  private settingsFile() {
    return path.join(this.companionDirectory(), 'settings.json');
  }
  private async writeSettings() {
    const settings: CompanionSettings = {
      version: 1,
      enabled: this.enabled,
      ...(this.port ? { port: this.port } : {}),
    };
    await atomicWriteTextDurable(this.settingsFile(), JSON.stringify(settings));
  }
  async initialize() {
    if (this.server) return;
    const directory = this.companionDirectory();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      const stored: unknown = JSON.parse(
        await readFile(this.settingsFile(), 'utf8')
      );
      if (validSettings(stored)) {
        this.enabled = stored.enabled;
        this.port = stored.port;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT')
        console.error('Could not read Ordin companion settings', error);
    }
    const certificate = await loadOrCreateCompanionCertificate(
      directory,
      'Ordin Companion'
    );
    this.certificateFingerprint = certificate.fingerprint;
    this.bonjour = (
      this.options.createBonjourAdvertiser ??
      (file => new CompanionBonjourAdvertiser(file))
    )(path.join(directory, 'bonjour-identity.json'));
    const devices = new CompanionDeviceStore(
      path.join(directory, 'devices.json')
    );
    const activity = new CompanionPhoneActivityStore(
      path.join(directory, 'activity.json')
    );
    await activity
      .migrateLegacy()
      .catch(error =>
        console.error('Could not initialize companion phone activity', error)
      );
    this.activityStore = activity;
    const workspace = new WorkspaceSnapshotStore(
      path.join(this.options.userDataDirectory, 'ordin-workspace.json')
    );
    const discovery =
      this.options.discovery ??
      new DiscoveryStore(
        path.join(this.options.userDataDirectory, 'discovery'),
        async () => ({ sourceStatus: 'failed', passages: [] })
      );
    const presence = new CompanionPresenceStore(
      path.join(directory, 'presence.json')
    );
    this.presence = presence;
    const canned =
      process.env.ORDIN_COMPANION_CONTRACT_EXECUTOR === '1'
        ? new CannedCompanionCommandExecutor(workspace)
        : undefined;
    this.server = new OrdinCompanionServer({
      certificate,
      devices,
      workspace,
      discovery,
      desktopName: desktopName(),
      appVersion: this.options.appVersion,
      commands:
        canned ??
        (this.options.workspaceWindow
          ? new CoordinatedCompanionCommandExecutor(
              new RendererCompanionCommandExecutor(
                this.options.workspaceWindow
              ),
              new SnapshotCompanionCommandExecutor(workspace)
            )
          : new SnapshotCompanionCommandExecutor(workspace)),
      idempotency: new CompanionIdempotencyStore(
        path.join(directory, 'idempotency.json')
      ),
      runs: new CompanionRunStore(path.join(directory, 'runs.json')),
      artifacts: new CompanionArtifactStore(path.join(directory, 'artifacts')),
      activity,
      captureUploads: new CompanionCaptureUploadStore(
        path.join(directory, 'capture-uploads')
      ),
      modelSettings: this.options.modelSettings,
      presentation:
        this.options.presentation ??
        (canned ? () => canned.presentationState() : undefined),
      presence,
    });
    if (this.enabled) {
      await this.startServer();
      await this.syncBonjour();
    }
  }
  private requireServer() {
    if (!this.server) throw new Error('Companion service is not initialized.');
    return this.server;
  }
  private async startServer() {
    const server = this.requireServer();
    if (server.listening) return;
    this.starting ??= server
      .start(this.port)
      .then(async () => {
        if (server.port && server.port !== this.port) {
          this.port = server.port;
          await this.writeSettings().catch(error =>
            console.error('Could not persist the Ordin companion port', error)
          );
        }
      })
      .finally(() => {
        this.starting = undefined;
      });
    await this.starting;
  }
  private async syncBonjour() {
    if (!this.bonjour) return;
    const server = this.server;
    const port = server?.listening ? server.port : undefined;
    let advertisement: CompanionBonjourAdvertisement | undefined;
    if (this.enabled && port && this.certificateFingerprint) {
      let paused = true;
      try {
        const presence = await this.presence?.state();
        paused = !presence || presence.paused;
      } catch {
        paused = true;
      }
      if (!paused) {
        advertisement = {
          port,
          certificateFingerprint: this.certificateFingerprint,
        };
      }
    }
    try {
      await this.bonjour.sync(advertisement);
    } catch (error) {
      console.error('Could not update companion Bonjour discovery', error);
    }
  }
  async status(): Promise<CompanionStatus> {
    const server = this.requireServer();
    const status = await server.status();
    return {
      enabled: this.enabled,
      listening: status.listening,
      ...(status.port ? { port: status.port } : {}),
      hosts: status.hosts,
      certificateFingerprint: status.certificateFingerprint,
      deviceCount: status.deviceCount,
      ...(status.activePairing ? { activePairing: status.activePairing } : {}),
    };
  }
  async setEnabled(enabled: boolean) {
    const operation = this.lifecycle.then(async () => {
      if (enabled) {
        await this.startServer();
        this.enabled = true;
      } else {
        this.enabled = false;
        await this.requireServer().stop();
      }
      await this.syncBonjour();
      await this.writeSettings();
    });
    this.lifecycle = operation.catch(() => {});
    await operation;
    return this.status();
  }
  async beginPairing() {
    if (!this.enabled)
      throw new Error('Enable companion access before pairing a device.');
    return this.requireServer().beginPairing();
  }
  cancelPairing(pairingId: string) {
    return this.requireServer().cancelPairing(pairingId);
  }
  listDevices() {
    return this.requireServer().listDevices();
  }
  listActivity() {
    if (!this.activityStore)
      throw new Error('Companion service is not initialized.');
    return this.activityStore.list();
  }
  phoneAccess() {
    if (!this.presence)
      throw new Error('Companion service is not initialized.');
    return this.presence.state();
  }
  async setPhoneAccessPaused(paused: boolean) {
    if (!this.presence)
      throw new Error('Companion service is not initialized.');
    const presence = this.presence;
    const operation = this.lifecycle.then(async () => {
      await presence.setPaused(paused);
      await this.syncBonjour();
    });
    this.lifecycle = operation.catch(() => {});
    await operation;
    return presence.state();
  }
  async revokeDevice(deviceId: string) {
    return this.requireServer().revokeDevice(deviceId);
  }
  async close() {
    const operation = this.lifecycle.then(async () => {
      await this.server?.stop().catch(() => {});
      await this.bonjour?.close().catch(() => {});
    });
    this.lifecycle = operation.catch(() => {});
    await operation;
  }
}
