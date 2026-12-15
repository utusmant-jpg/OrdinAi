// The same signer runs on the main binary, NSIS's embedded uninstaller and
// the final installer. Never fall back to an unsigned file in a release.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const {
  ORDIN_WINDOWS_CERT_SHA1: thumbprint,
  ORDIN_AZURE_SIGNING_DLIB: dlib,
  ORDIN_AZURE_SIGNING_METADATA: metadata,
} = process.env;

if (process.platform !== 'win32' || !file)
  throw new Error('Sign an executable on a Windows release runner.');
let identity;
let timestamp;
if (metadata || dlib) {
  if (!dlib || !metadata || thumbprint)
    throw new Error('Choose a single Windows signing identity.');
  const config = JSON.parse(readFileSync(metadata, 'utf8'));
  if (
    !/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/i.test(
      config.Endpoint
    ) ||
    !config.CodeSigningAccountName ||
    !config.CertificateProfileName
  )
    throw new Error(
      'An Artifact Signing endpoint, account and profile are required.'
    );
  identity = ['/dlib', dlib, '/dmdf', metadata];
  timestamp = 'http://timestamp.acs.microsoft.com';
} else {
  if (!/^[0-9a-f]{40}$/i.test(thumbprint ?? ''))
    throw new Error(
      'Configure Microsoft Artifact Signing or ORDIN_WINDOWS_CERT_SHA1.'
    );
  identity = ['/sha1', thumbprint];
  timestamp = 'http://timestamp.digicert.com';
}
const run = (...args) =>
  execFileSync('signtool.exe', args, { stdio: 'inherit' });
run(
  'sign',
  '/fd',
  'SHA256',
  '/tr',
  timestamp,
  '/td',
  'SHA256',
  ...identity,
  file
);
run('verify', '/pa', '/all', '/tw', file);
