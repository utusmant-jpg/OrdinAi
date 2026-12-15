# Ordin desktop shell

Build the local Windows or Linux app using an ARM64 or x64 Node.js runtime
(22.19 or later in the 22.x line). From the checkout root, run

```powershell
node affine/packages/frontend/apps/electron/scripts/build-ordin.mjs
```

Run `npm run windows:start` from the checkout root. Keep the executable and its
neighboring runtime files with the executable. The build uses the checked-in
Yarn version and lockfile, packages one React renderer and enables Electron’s
sandbox and archive-integrity fuses.

The package includes the offline PDF.js viewer, the Skia canvas binding for the
target architecture, and Tesseract OCR with the English integer model from
[tessdata_best](https://github.com/tesseract-ocr/tessdata_best/blob/main/LICENSE).
Their runtime files and dependency notices ship under `resources/document-tools`.

Ordin keeps its local interface state under the `ordin-shell://workspace`
origin in its platform-specific application-data directory. To run two isolated instances, launch the second
with `--user-data-dir=<absolute-path>`. Each profile has one native window.
The new shell leaves earlier document databases in their original location.

For development after dependency installation, run
`node scripts/bundle-ordin.mjs` in this directory, then start Electron here.
Use `node scripts/package-ordin.mjs --out <directory>` to package an existing
build in a separate location for testing.

The [source license](../../../../LICENSE) and [MIT notice](../../../../LICENSE-MIT)
accompany the app with notices for its UI dependencies and Electron runtime.
