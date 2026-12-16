// Only repository administrators enroll a signing identity. A dispatch must
// never supply the profile or the publisher expected on the finished files.
const { createHash } = require('node:crypto');
const { appendFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const {
  AZURE_CLIENT_ID: client = '',
  AZURE_SIGNING_ACCOUNT: account = '',
  AZURE_SIGNING_ENDPOINT: endpoint = '',
  AZURE_SIGNING_PROFILE: profile = '',
  AZURE_SUBSCRIPTION_ID: subscription = '',
  AZURE_TENANT_ID: tenant = '',
  ORDIN_WINDOWS_PUBLISHER_SHA256: publisher = '',
} = process.env;
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
if (![client, subscription, tenant].every(id => guid.test(id)) ||
    !/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/.test(endpoint) ||
    !/^[a-z][a-z0-9-]{2,23}$/i.test(account) || !/^[a-z][a-z0-9-]{4,99}$/i.test(profile)) {
  throw Error('Configure Microsoft Public Trust as described in docs/windows-signing.md.');
}
// Match the profile itself even if its Entra application or endpoint changes.
const profileId = createHash('sha256')
  .update([account, profile].join('\n').toLowerCase())
  .digest('hex');
if (profileId === '08ef37c4830c7dc945d10190053adddcfe812157c1219c60c01b566c21ec9512') {
  throw Error('This signing profile was retired. Enroll a verified organization profile.');
}
if (!/^[a-f0-9]{64}$/i.test(publisher)) {
  throw Error('Approve the business publisher in ORDIN_WINDOWS_PUBLISHER_SHA256 before signing.');
}
for (const [key, id] of Object.entries({client, tenant, subscription})) {
  console.log('::add-mask::' + id);
  appendFileSync(process.env.GITHUB_OUTPUT, key + '=' + id + '\n');
}
const metadata = join(process.env.RUNNER_TEMP, 'signing.json');
writeFileSync(metadata, JSON.stringify({
  Endpoint: endpoint,
  CodeSigningAccountName: account,
  CertificateProfileName: profile,
  CorrelationId: process.env.GITHUB_SHA,
  ExcludeCredentials: [
    'ManagedIdentityCredential', 'WorkloadIdentityCredential', 'SharedTokenCacheCredential',
    'VisualStudioCredential', 'VisualStudioCodeCredential', 'AzurePowerShellCredential',
    'AzureDeveloperCliCredential', 'InteractiveBrowserCredential',
  ],
}));
appendFileSync(process.env.GITHUB_ENV, 'ORDIN_AZURE_SIGNING_METADATA=' + metadata + '\n');
