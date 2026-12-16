# Publish Ordin for Windows

Windows x64 and ARM64 have separate, complete NSIS installers. The public [OrdinAi](https://github.com/utusmant-jpg/OrdinAi) release includes both installers and SHA-256 checksums. Windows distribution currently uses unsigned packages. The Mac release is independent.

## Release unsigned installers

1. Run **Test both Windows installers** on `main`. Keep the resulting `setup-check-…` draft private. Check the run completed successfully for both architectures.
2. Download both files from that draft into an empty directory, inspect the packages and confirm each digest matches GitHub. In Bash, generate the approval hash over this exact file list with LF line endings.

   ```bash
   sha256sum Ordin-Setup-ARM64-unsigned.exe Ordin-Setup-x64-unsigned.exe > SHA256SUMS.txt
   sha256sum SHA256SUMS.txt
   ```

3. Run **Publish unsigned Windows installers** on `main` with the test tag and the last SHA-256 value. It checks the original run, source revision and approved bytes. If the app has changed, rebuild. It stages a separate release, checks that setup, the app and uninstaller are unsigned on both native Windows runners, tests installation, launch, upgrade and removal, then verifies the files again before publication. No Azure signing permissions are required.
4. Download both public files, verify them with `sha256sum -c SHA256SUMS.txt` and update the website and README. Label unsigned builds clearly. A checksum verifies file integrity. It does not verify the publisher.

## Optional signed distribution

The **Signed Windows installers** workflow uses Microsoft Artifact Signing and GitHub OpenID Connect. The private key stays with Microsoft. This is a separate, explicit release path. A signing failure must never automatically publish an unsigned package.

## Approve a business publisher before signing

Windows displays certificate information in installer dialogs and makes it available to anyone with a copy of the file. A signature can be valid and still expose a personal name and location. Renaming the product or the signing account cannot change those fields.

Use a verified organization with a name and business location approved for public display. In Azure, review **Certificate Subject Preview**, including the common name, organization, city, state and country. Leave **Include street address** and **Include postal code** off. Stop if any personal information appears. Remove the release identity’s signer role from retired profiles.

## One-time setup for the publisher

1. Follow the [Microsoft Artifact Signing quickstart](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart). Choose a subscription and billing tier, create the signing account, complete **Public Trust** organization identity validation and create a **Public Trust** certificate profile. Check the verified publisher name. Microsoft sets the eligibility, documentation and pricing.
2. In Microsoft Entra, register a dedicated application for Ordin releases. In its **Certificates & secrets → Federated credentials**, select **Add credential → Other issuer** to enter the exact GitHub subject for `main`. Use issuer `https://token.actions.githubusercontent.com`, subject `repo:utusmant-jpg@284078375/OrdinAi@1494511877:ref:refs/heads/main` and audience `api://AzureADTokenExchange`. No client secret or certificate export is needed.
3. In the signing profile’s **Access control (IAM)**, grant the application **Artifact Signing Certificate Profile Signer** on that profile. Protect the main branch and restrict who can change workflows and initiate releases.
4. Open [Actions variables](https://github.com/utusmant-jpg/OrdinAi/settings/variables/actions) in OrdinAi and add these seven repository variables. Keep identity documents, keys and billing details out of GitHub.

| Variable | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | Application (client) ID of the Entra application |
| `AZURE_TENANT_ID` | Directory (tenant) ID |
| `AZURE_SUBSCRIPTION_ID` | Subscription containing the signing account |
| `AZURE_SIGNING_ENDPOINT` | Endpoint for the account’s region, e.g. `https://eus.codesigning.azure.net` for East US |
| `AZURE_SIGNING_ACCOUNT` | Artifact Signing account name |
| `AZURE_SIGNING_PROFILE` | Approved organization certificate profile name |
| `ORDIN_WINDOWS_PUBLISHER_SHA256` | SHA-256 of the approved certificate subject in DER format |

Use a privately signed test file from the new business profile on a trusted Windows machine. In PowerShell 7, inspect the full subject locally and compare it with the approved preview. Only after approval, save the resulting hash as the last variable above. Keep the file and subject out of public logs.

```powershell
$sig = Get-AuthenticodeSignature -LiteralPath .\PublisherTest.exe
if ($sig.Status -ne 'Valid') { throw 'Invalid test signature' }
$sig.SignerCertificate.Subject
[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($sig.SignerCertificate.SubjectName.RawData))
```

The subject check covers location as well as the name. Unlike a leaf certificate thumbprint it remains stable when a short-lived certificate rotates with the same encoded subject. If the subject changes, repeat the review before updating the hash.

This repository uses [immutable GitHub subjects](https://docs.github.com/en/actions/reference/security/oidc#immutable-subject-claims). The numeric IDs above bind the credential to this owner and repository. Recheck the subject after a transfer or rename.

## Release from main

Run **Actions → Signed Windows installers → Run workflow** on `main`. The workflow accepts signing settings only from repository variables. A missing publisher hash or retired profile blocks signing. A different certificate subject blocks upload.

Leave **Publish** unchecked to test signing. Both modes use the paid signing service. Review the verification result, timestamp and file hashes in the run summary. Check **Publish** on the release run to upload both installers and checksums.

The workflow builds both packages, signs and timestamps Ordin.exe, the embedded uninstaller and each final setup file, then verifies the signatures. Publication stages both files in a draft and verifies their SHA-256 digests. Native Windows x64 and ARM64 runners check the signatures on the installer, installed application and uninstaller, open the application, upgrade it and uninstall it. Only after both pass does the workflow recheck the downloads and publish the release. If an upload fails, inspect the draft before retrying. Never promote an incomplete draft. The tag uses the application version and first eight characters of the public source commit.

From a clean Windows account, download the files from [Releases](https://github.com/utusmant-jpg/OrdinAi/releases). Compare the hashes with `SHA256SUMS.txt`, check **Properties → Digital Signatures**, and smoke-test install, upgrade and uninstall on each architecture. A valid signature identifies the publisher. Windows may still show reputation prompts for new software.

## Local packaging

Install [NSIS 3](https://nsis.sourceforge.io/Download). On a Windows build host with the Windows SDK, the installer command also supports an existing trusted code-signing certificate in the current user's certificate store via `ORDIN_WINDOWS_CERT_SHA1` (its thumbprint). For an internal, unsigned packaging test only, use these commands in PowerShell from the checkout root.

```powershell
npm run windows:build -- --platform win32 --arch x64 --out "$PWD\artifacts"
npm run windows:installer -- "$PWD\artifacts\Ordin-win32-x64" "$PWD\setup" x64 --unsigned
```

Substitute `arm64` for all three occurrences of `x64` for the other architecture. Private test installers use an explicit `-unsigned.exe` suffix. The public release uses `Ordin-Setup-x64.exe` and `Ordin-Setup-ARM64.exe` and lists those filenames in its checksum file. Distribute only packages that passed both native checks. The in-app update feed uses its own signature and separate release procedure.
