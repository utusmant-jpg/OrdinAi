# Sign and publish Ordin for Windows

The public release repository is [OrdinAi](https://github.com/utusmant-jpg/OrdinAi). A Windows release contains one installer for x64, one for ARM64 and the SHA-256 checksums. The **Signed Windows installers** workflow uses Microsoft Artifact Signing and GitHub OpenID Connect. The private key stays with Microsoft.

## One-time setup for the publisher

1. Follow the [Microsoft Artifact Signing quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart). Choose a subscription and billing tier, create the signing account, complete identity validation for **Public Trust** and create a **Public Trust** certificate profile. Check the verified publisher name. Microsoft sets the eligibility, documentation and pricing.
2. In Microsoft Entra, register a dedicated application for Ordin releases. In its **Certificates & secrets → Federated credentials**, add a credential for GitHub Actions on the branch `main` of `utusmant-jpg/OrdinAi`. Use issuer `https://token.actions.githubusercontent.com`, subject `repo:utusmant-jpg/OrdinAi:ref:refs/heads/main` and audience `api://AzureADTokenExchange`. No client secret or certificate export is needed.
3. In the signing profile’s **Access control (IAM)**, grant the application **Artifact Signing Certificate Profile Signer** on that profile. Protect the main branch and restrict who can change workflows and initiate releases.
4. Open [Actions variables](https://github.com/utusmant-jpg/OrdinAi/settings/variables/actions) in OrdinAi and add these six repository variables. Keep identity documents, keys and billing details out of GitHub.

| Variable | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | Application (client) ID of the Entra application |
| `AZURE_TENANT_ID` | Directory (tenant) ID |
| `AZURE_SUBSCRIPTION_ID` | Subscription containing the signing account |
| `AZURE_SIGNING_ENDPOINT` | Endpoint for the account’s region, e.g. `https://eus.codesigning.azure.net` for East US |
| `AZURE_SIGNING_ACCOUNT` | Artifact Signing account name |
| `AZURE_SIGNING_PROFILE` | Public Trust certificate profile name |

## Release from main

Run **Actions → Signed Windows installers → Run workflow** on `main`. Leave **Publish** unchecked to test signing. Both modes use the paid signing service. Review the publisher, timestamp and hashes in the run summary. Check **Publish** on the release run to upload both installers and checksums.

The workflow builds both packages, signs and timestamps Ordin.exe, the embedded uninstaller and each final setup file, then verifies the signatures. Publication checks GitHub’s uploaded SHA-256 digests against the local files before marking the release public. If an upload fails, inspect the draft before retrying. Never promote an incomplete draft. The tag uses the application version and first eight characters of the public source commit.

From a clean Windows account, download the files from [Releases](https://github.com/utusmant-jpg/OrdinAi/releases). Compare the hashes with `SHA256SUMS.txt`, check **Properties → Digital Signatures**, and smoke-test install, upgrade and uninstall on each architecture. A valid signature identifies the publisher. Windows may still show reputation prompts for new software.

## Local packaging

Install [NSIS 3](https://nsis.sourceforge.io/Download). On a Windows build host with the Windows SDK, the installer command also supports an existing trusted code-signing certificate in the current user's certificate store via `ORDIN_WINDOWS_CERT_SHA1` (its thumbprint). For an internal, unsigned packaging test only, use these commands in PowerShell from the checkout root.

```powershell
npm run windows:build -- --platform win32 --arch x64 --out "$PWD\artifacts"
npm run windows:installer -- "$PWD\artifacts\Ordin-win32-x64" "$PWD\setup" x64 --unsigned
```

Substitute `arm64` for all three occurrences of `x64` for the other architecture. Test installers have an explicit `-unsigned.exe` suffix. Keep them out of public releases. The in-app update feed uses its own signature and separate release procedure.

## Check installers on Windows before a release

The separate **Test both Windows installers** workflow builds without signing credentials. It stages an unpublished test draft so the two native runners can verify their downloads. Each runner installs the matching app, checks the shortcuts, opens a window, repeats setup, uninstalls and checks that a profile file survived. Only repository writers can access the draft. Delete the draft when internal testing is complete. The workflow has no publish step.
