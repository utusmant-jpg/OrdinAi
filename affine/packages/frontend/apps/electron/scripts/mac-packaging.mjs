import path from 'node:path';
import { fileURLToPath } from 'node:url';

const electronDir = fileURLToPath(new URL('../', import.meta.url));

export const macBonjourServices = ['_ordin-companion._tcp'];
export const macLocalNetworkUsageDescription =
  'Ordin uses the local network only so a paired iPhone can reach this desktop workspace.';
export const macAudioCaptureUsageDescription =
  'Ordin captures app audio only when you start a matter recording.';
export const macExtendInfo = {
  NSAudioCaptureUsageDescription: macAudioCaptureUsageDescription,
  NSBonjourServices: macBonjourServices,
  NSLocalNetworkUsageDescription: macLocalNetworkUsageDescription,
};
export const macEntitlementsPath = path.join(
  electronDir,
  'resources/entitlements.mac.plist'
);

export function macSigningIdentity(env = process.env) {
  return env.ORDIN_MAC_SIGN_IDENTITY || env.CSC_NAME || undefined;
}

export function ordinMacSignOptions(identity = macSigningIdentity()) {
  return {
    ...(identity ? { identity } : {}),
    hardenedRuntime: true,
    // These tools are signed before the main bundle embeds their digests.
    ignore: file => /\/document-tools\/media\/ff(mpeg|probe)$/.test(file),
    continueOnError: false,
    optionsForFile(filePath) {
      // Keep Electron's per-helper entitlements. Only the top-level app bundle
      // needs Ordin's explicit hardened-runtime entitlement set.
      return filePath.includes('.app/')
        ? {}
        : { entitlements: macEntitlementsPath };
    },
  };
}
