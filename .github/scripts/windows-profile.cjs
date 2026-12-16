// GitHub repository variables are the normal configuration. For a one-off
// release only accept the complete enrolled profile from the dispatch event.
// These six identifiers are configuration. Authentication uses GitHub OIDC.
const { createHash } = require('node:crypto');
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const keys = [
  'AZURE_CLIENT_ID',
  'AZURE_SIGNING_ACCOUNT',
  'AZURE_SIGNING_ENDPOINT',
  'AZURE_SIGNING_PROFILE',
  'AZURE_SUBSCRIPTION_ID',
  'AZURE_TENANT_ID',
];
const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const input = event.inputs?.signing_profile;
let config = process.env;
if (input) {
  if (keys.some(k => process.env[k]))
    throw Error('Do not override configured Azure repository variables.');
  try {
    config = JSON.parse(input);
  } catch {
    throw Error('The signing profile must be JSON with the six Azure identifiers.');
  }
  if (!config || Object.keys(config).length !== keys.length ||
      keys.some(k => typeof config[k] !== 'string') ||
      createHash('sha256').update(keys.map(k => config[k]).join('\n')).digest('hex') !==
        '1a6e245a94f27de3e98014c7b2b569f43687a20b3056f7c246405a09d0656a9f') {
    throw Error('This one-off configuration does not match the enrolled release profile.');
  }
}
const [client, account, endpoint, profile, subscription, tenant] = keys.map(k => config[k] || '');
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
if (![client, subscription, tenant].every(id => guid.test(id)) ||
    !/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/.test(endpoint) ||
    !/^[a-z][a-z0-9-]{2,23}$/i.test(account) || !/^[a-z][a-z0-9-]{4,99}$/i.test(profile)) {
  throw Error('Configure Microsoft Public Trust as described in docs/windows-signing.md.');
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
