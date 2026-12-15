import type { ModelResult } from './ordin-models';

export type CompanionHost = {
  host: string;
  port: number;
};

export type CompanionPairingPayload = {
  type: 'ordin.companion.pairing';
  version: 1;
  pairingId: string;
  secret: string;
  desktopName: string;
  hosts: CompanionHost[];
  certificateFingerprint: string;
  expiresAt: number;
};

export type CompanionDeviceInfo = {
  id: string;
  name: string;
  platform: 'ios';
  model?: string;
  appVersion: string;
  scopes?: ('companion.read' | 'companion.write')[];
  createdAt: number;
  lastSeenAt?: number;
  revokedAt?: number;
};

export type CompanionStatus = {
  enabled: boolean;
  listening: boolean;
  port?: number;
  hosts: CompanionHost[];
  certificateFingerprint?: string;
  deviceCount: number;
  activePairing?: {
    pairingId: string;
    expiresAt: number;
  };
};

export type CompanionPhoneActivityKind =
  | 'matter-created'
  | 'matter-updated'
  | 'thread-created'
  | 'thread-updated'
  | 'thread-deleted'
  | 'files-updated'
  | 'capture-uploaded'
  | 'review-updated' | 'review-created'
  | 'finding-updated'
  | 'draft-updated'
  | 'plea-offer-updated'
  | 'redacted-pdf-artifact-created'
  | 'evidence-process-completed'
  | 'chat-message-completed'
  | 'binder-action-completed'
  | 'workflow-run-completed'
  | 'research-run-completed'
  | 'workspace-updated';

export type CompanionPhoneActivity = {
  id: string;
  deviceId: string;
  deviceName: string;
  occurredAt: number;
  kind: CompanionPhoneActivityKind;
  action: string;
  subject?: string;
  detail?: string;
  projectId?: string;
  projectName?: string;
  threadId?: string;
  reviewId?: string;
  findingId?: string;
  fileId?: string;
  offerId?: string;
  exhibitId?: string;
  artifactId?: string;
  runId?: string;
};

export type CompanionDevicePresence = {
  deviceId: string;
  connected: boolean;
  lastSeenAt?: number;
  address?: string;
};

export type CompanionPhoneAccessState = {
  paused: boolean;
  devices: CompanionDevicePresence[];
};

export type CompanionBridge = {
  status(): Promise<ModelResult<CompanionStatus>>;
  setEnabled(enabled: boolean): Promise<ModelResult<CompanionStatus>>;
  beginPairing(): Promise<ModelResult<CompanionPairingPayload>>;
  cancelPairing(pairingId: string): Promise<ModelResult<boolean>>;
  listDevices(): Promise<ModelResult<CompanionDeviceInfo[]>>;
  revokeDevice(deviceId: string): Promise<ModelResult<boolean>>;
  listActivity(): Promise<ModelResult<CompanionPhoneActivity[]>>;
  phoneAccess(): Promise<ModelResult<CompanionPhoneAccessState>>;
  setPhoneAccessPaused(
    paused: boolean
  ): Promise<ModelResult<CompanionPhoneAccessState>>;
};

declare global {
  interface Window {
    ordinCompanion?: CompanionBridge;
  }
}
