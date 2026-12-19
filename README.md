<p align="center"><img src="docs/brand/png/ordin-icon-128.png" width="60" alt=""></p>
<h1 align="center">Ordin · Criminal discovery review for defense lawyers</h1>
<p align="center"><strong>Review the whole discovery folder in one free, open-source desktop app.</strong><br>
Read scanned PDFs, handwritten notes and scene drawings with AI. Compare police reports and photos with body camera footage, 911 calls and interviews. Open the cited page or timestamp to check each answer. Your AI provider may charge for processing.</p>

<p align="center"><strong>Download Ordin</strong> &nbsp; <a href="https://github.com/utusmant-jpg/OrdinAi/releases/download/v0.27.6-99222191/Ordin-Setup-x64.exe"><strong>Windows x64</strong></a> &nbsp;·&nbsp; <a href="https://github.com/utusmant-jpg/OrdinAi/releases/download/v0.27.6-99222191/Ordin-Setup-ARM64.exe"><strong>Windows ARM64</strong></a> &nbsp;·&nbsp; <a href="https://github.com/utusmant-jpg/OrdinAi/releases/download/macos-0.27.5-arm64/Ordin-0.27.5-Apple-Silicon.dmg"><strong>Mac (Apple silicon)</strong></a><br>Windows installers are unsigned. The Mac download is signed and notarized.</p>

<p align="center"><a href="#ai-models"><strong>Start here · Set up Vercel and see AI costs ↓</strong></a><br>One hour of recording, first pass only · About $0.10 for a transcript or $0.30 in our video example including speech.</p>

<p align="center"><a href="https://useordin.com"><strong>useordin.com</strong></a> &nbsp;·&nbsp; <a href="#get-started">Install guide</a> &nbsp;·&nbsp; <a href="https://useordin.com/body-camera-transcription">How to transcribe body cam video</a> &nbsp;·&nbsp; <a href="https://useordin.com/desktop/sample-video.pdf">Sample transcript and video analysis (PDF)</a> &nbsp;·&nbsp; <a href="https://useordin.com/demo">Try a case</a></p>

## What did the witness draw?

The typed statement says “at the corner.” **Which corner?** In this fictional example, the witness marked an X beside the pharmacy, across Pine Street from the bank. The handwritten time reads 9:15, but the witness didn’t specify AM or PM.

<p align="center"><a href="docs/readme/witness-sketch.svg"><img src="docs/readme/witness-sketch.svg" width="640" alt="Fictional witness statement with a hand-drawn intersection, an arrow pointing to the pharmacy corner and a handwritten time"></a></p>

### Review scanned PDFs, handwriting and photos

1. **Add the discovery folder.** Connect a vision model under **Settings → AI account**. Create a case and add reports, scans, photos and recordings together. Open **Files** to check what Ordin could read.
2. **Ask about the page itself.** Ordin can examine PDF pages as images, even when there’s no selectable text. It can read legible handwriting and describe drawings, map labels, checkboxes, stamps and crossed-out entries. Try *“Which boxes are marked on the consent form? Quote the handwritten changes and cite the page.”*
3. **Compare the sources.** Ask *“Which photos show the pharmacy entrance? When does the witness describe where they stood?”* Check the original page, photos and recording before relying on a reading. Save the relevant findings for your timeline or hearing packet.

[See how to compare exhibits](https://useordin.com/criminal-discovery-software#documents) · [Open the case walkthrough](#case-walkthrough)

## Body camera transcription and video analysis

> **When did the driver object to the search?**<br>
> **00:13.640** · Quick chat, fictional Oak Street recording · “I do not consent. I do not want you searching my car.”

[![Ordin showing the driver's words, the selected transcript line and video playback at 00:13.640 in the fictional Oak Street recording](docs/readme/ordin-quick-seek.png)](docs/readme/ordin-quick-seek.png)

### How to transcribe body camera footage

Ordin processes speech across the full audio track of each body-worn camera video. Visual analysis uses sampled frames. The timestamped transcript and the frame descriptions let you find the passage to replay.

1. **Get a full transcript.** Connect a speech model and a vision model in **Settings → AI account**. In **Tools → Video analyzer**, queue one or more body-worn camera recordings. Each video gets its own PDF with a timestamped transcript of detected speech, speaker labels when available, a chronological summary and notes on sampled frames.
2. **Check the recording.** Attach a clip in **Quick chat** and [ask for an exact quote and timestamp](docs/readme/ordin-quick-chat.png). The example above uses a synthetic 20-second recording. Play the original to check voices, overlapping speech and events between samples.
3. **Compare the evidence.** Add the footage, police reports, dispatch audio and witness statements to a case. Ask Ordin to show where the accounts differ and open the cited pages and timestamps side by side.

[**Body camera review worksheet**](docs/body-camera-review.md) · [**Printable discovery checklist (PDF)**](https://useordin.com/desktop/ordin-criminal-discovery-checklist.pdf)

## Evidence review for public defenders

| Question | Try it with fictional evidence |
| --- | --- |
| Was the same exchange visible on the second camera? | [Line up two videos with the timestamp calculator](https://useordin.com/body-camera-video-analysis#calculator). It runs in your browser without uploading recordings. |
| Did the witness supply that detail or repeat it? | [Check speaker labels and compare the audio transcripts](https://useordin.com/police-audio-transcription). |
| When did the officer arrive? | [Compare two police accounts with the dispatch log](https://useordin.com/criminal-discovery-software) and [open the cited entries](https://useordin.com/demo?question=timeline). |
| What remains to be checked before the hearing? | [Work through the 15-point criminal discovery checklist](https://useordin.com/criminal-discovery-checklist) and print a copy. |

Your case index lives on your computer. **Ordin charges no seat, case or recording fees.** You choose the services that receive material for AI processing. [Review the data sharing details](https://useordin.com/privacy) before using client files.

[Get started](#get-started) · [Recording tools](#recording-tools) · [Case walkthrough](#case-walkthrough) · [AI models](#ai-models) · [Privacy and cost](#privacy-and-cost) · [Build from source](#build-from-source)

## Get started

### Download Ordin for Windows or Mac

| Computer | Installer |
| --- | --- |
| Windows on Intel or AMD | [**Windows x64**](https://github.com/utusmant-jpg/OrdinAi/releases/download/v0.27.6-99222191/Ordin-Setup-x64.exe) |
| Windows on Snapdragon or another Arm processor | [**Windows ARM64**](https://github.com/utusmant-jpg/OrdinAi/releases/download/v0.27.6-99222191/Ordin-Setup-ARM64.exe) |
| Mac with an Apple M-series chip | [**Mac (Apple silicon)**](https://github.com/utusmant-jpg/OrdinAi/releases/download/macos-0.27.5-arm64/Ordin-0.27.5-Apple-Silicon.dmg) |

**Windows** · Check **Settings → System → About → System type** to choose a version. Each EXE includes the desktop app and its media and document tools. Close Ordin, open the installer and choose whether to create a desktop shortcut. These builds are **unsigned**, so Windows may show **Unknown publisher** or a SmartScreen warning. Managed PCs may block installation.

**Mac** · Open the signed, notarized DMG and drag Ordin to **Applications**. You can also [try a fictional case in your browser](https://useordin.com/demo) without signing in.

[Windows checksums](https://github.com/utusmant-jpg/OrdinAi/releases/download/v0.27.6-99222191/SHA256SUMS.txt) · [Mac checksum](https://github.com/utusmant-jpg/OrdinAi/releases/download/macos-0.27.5-arm64/Ordin-0.27.5-Apple-Silicon.dmg.sha256) · [Installation guide](docs/user-guide.md#install-on-windows) · [Build from source](#build-from-source)

| What you have | Where to start | What you can do |
| --- | --- | --- |
| One exhibit or a few related files | **Quick chat → Attach** | Ask about a video, compare two documents or check a spreadsheet. Reopen the conversation in History. |
| Calls, interviews or footage | **Tools** | Queue recordings and export a separate PDF for each file. |
| A discovery production | **All cases → New case** | Add files or folders, check reading progress, compare accounts, save findings and prepare drafts. |

For AI features, connect an account in **Settings → AI account**. [See our model recommendations](#ai-models) before adding client material. The screenshots and PDFs here use fictional case files and synthetic recordings. Select any image to enlarge it, or [browse all 23 screenshots in one PDF](https://useordin.com/desktop/ordin-guide.pdf).

## Recording tools

### Audio transcription for 911 calls, dispatch and police interviews

Drop several calls or interviews into **Tools → Audio transcription**. Each PDF includes the filename, duration, source hash, timestamps and speaker labels when available. The queue runs one recording at a time while you keep working. Save one report or use **Save all ready PDFs**.

[![Two audio files in Tools with Radio dispatch being processed and Witness statement queued](docs/readme/ordin-tools-queue.png)](docs/readme/ordin-tools-queue.png)

[**Open the dispatch transcript**](docs/readme/sample-audio.pdf) · [**Open the witness transcript**](docs/readme/sample-witness.pdf) · [See the finished queue](docs/readme/ordin-tools-audio.png)

### Video analyzer for body cams and interviews

Choose **Video analyzer** for a chronological account of speech and visible events, a transcript when audio is available, and notes on each sampled frame. In the [**five-page sample report**](docs/readme/sample-video.pdf), you can follow the exchange on page one and inspect the individual observations that follow.

| [![Video analysis in progress while both audio reports are available](docs/readme/ordin-tools-video.png)](docs/readme/ordin-tools-video.png) | [![Three completed files with individual and batch PDF export controls](docs/readme/ordin-tools-ready.png)](docs/readme/ordin-tools-ready.png) |
| --- | --- |
| **Watch progress** as the video runs alongside completed jobs. | **Save the batch** as individual PDFs in a folder you choose. |

The PDF locates the objection at **00:13.700**, 60 milliseconds after the Quick chat playback point shown above. The example covers 17 sampled frames in a 20-second clip. Sampling can miss a brief event. [Seek to the exchange in the player](docs/readme/ordin-quick-seek.png) to check the words, speaker and timing against the original. In case recordings, you can correct speaker labels while preserving the original transcription.

## Case walkthrough

### Did the driver consent?

In the fictional *State v. Reyes*, the incident report says the driver consented. The body-camera transcript records “I don’t want you searching my car.” Start with **Ask Ordin** and compare the report, witness statement and transcript. Choose a citation to read the surrounding exchange alongside the answer.

[![Ask Ordin comparing three sources with Trooper Diaz’s body-camera transcript open in the side panel](docs/readme/ordin-ask-with-source.png)](docs/readme/ordin-ask-with-source.png)

<details>
<summary><strong>Intake and search</strong> · Open the case, inspect coverage, find a phrase and add a note</summary>

| [![All cases with State v. Reyes](docs/readme/ordin-all-cases.png)](docs/readme/ordin-all-cases.png) | [![Case home with four files read](docs/readme/ordin-case-home.png)](docs/readme/ordin-case-home.png) |
| --- | --- |
| **All cases** keeps each matter’s evidence, conversations and drafts together. | **Case home** shows progress, recent chats, hearing details and the case brief. |
| [![Highlighted phrase in the transcript](docs/readme/ordin-files.png)](docs/readme/ordin-files.png) | [![A note saved alongside the original transcript](docs/readme/ordin-note.png)](docs/readme/ordin-note.png) |
| **Files** shows what was read. Check Details for coverage, then search for a phrase or identifier. | **Your note** keeps your observation beside the original source. |

Use **Options** to narrow a question to selected exhibits. For complex questions, `/deep` can run parallel checks on chronology, disagreements and missing evidence, then return the answer to the same chat. These checks use additional model requests.

</details>

### Who could have seen the search?

The incident report places Sergeant Ortiz at the scene at **22:14**. His supplemental report says **22:19**, after the trunk search had started. Open **Review → Brief** to see the two passages together. Use the timeline to examine the order of events and **People** to compare what each person said.

[![The case brief opens a five-minute difference between two reports, with links to both source passages](docs/readme/ordin-review-brief.png)](docs/readme/ordin-review-brief.png)

<details>
<summary><strong>Review the details</strong> · Timeline, people, comparisons and saved findings</summary>

| [![Timeline of the stop](docs/readme/ordin-review-timeline.png)](docs/readme/ordin-review-timeline.png) | [![People connected to the stop](docs/readme/ordin-review-people.png)](docs/readme/ordin-review-people.png) |
| --- | --- |
| **Timeline** puts events in order with their sources. | **People** brings the accounts of each person together. |
| [![Arrival time comparison and both supporting sources](docs/readme/ordin-review-conflicts.png)](docs/readme/ordin-review-conflicts.png) | [![Saved finding with both source passages](docs/readme/ordin-finding.png)](docs/readme/ordin-finding.png) |
| **All entries** lets you search beyond the brief and open both sides of a discrepancy. | **My work** keeps the findings you select for follow-up. |

</details>

### Turn the comparison into hearing prep

Save the two passages to **My work**. Choose findings for a [hearing packet, witness outline or discovery request](docs/readme/ordin-hearing.png). Ask the case chat for a Word memo, an exhibit spreadsheet or a presentation. In **Drafts**, open the document beside the case, inspect its sources and export it for editing or as a PDF.

[![A Word memo on consent with its source list and Save as PDF and Open in Word actions](docs/readme/ordin-drafts.png)](docs/readme/ordin-drafts.png)

## AI models

### Connect Ordin to Vercel

**Ordin is free.** Vercel bills for AI use. For one hour of recording, budget about **$0.10 for a transcript** or **$0.30 for video including the transcript** in the example below. The video price already includes speech. These are first-pass estimates. More questions, extra frames, repeat processing and provider fees can increase your bill.

1. **Open Vercel.** [Sign up](https://vercel.com/signup) or [open AI Gateway](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway). If asked to choose a team, select the account that will pay. You can skip creating a website or project.
2. **Set a budget.** On the Hobby plan, free credits alone do not unlock zero data retention (ZDR). Unless you have an active Token Pass, click the **credit balance** at the top right, choose an amount, then **Continue to Payment → Confirm and Pay**. Leave **Auto Top-Up** off for a one-time purchase. [See Vercel’s billing guide](https://vercel.com/docs/ai-gateway/pricing#top-up-your-ai-gateway-credits).
3. **[Create an API key](https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys%3FshowCreateKeyModal%3Dtrue&title=AI+Gateway+API+Keys).** This is a private code that lets Ordin use your Vercel balance. In **AI Gateway → API Keys**, name the key **Ordin**, click **Create API Key** and copy it. Keep it private.
4. **Open Ordin.** Go to **Settings → AI account → Use an API key → Vercel AI Gateway**. Paste the code there. Under **Choose models yourself**, select the **Vercel AI Gateway (ZDR)** version for each job.

| Task | Recommended model | Model ID |
| --- | --- | --- |
| Audio, including speech in video | **MAI Transcribe 2.5** | `microsoft/mai-transcribe-2.5` |
| Chat, writing and comparisons | **GPT 6 Luna** | `openai/gpt-6-luna` |
| Pages, photos, sampled video frames and file review | **Claude Haiku 5.5** | `anthropic/claude-haiku-5.5` |

**Try one minute first.** Open **Tools → Audio transcription** and add a short, non-confidential recording. Check **Settings → AI account → Costs and usage** and your Vercel balance before adding a full case. [Review automatic reading settings](docs/readme/ordin-reading.png).

[![Ordin’s AI account screen with Vercel AI Gateway ZDR routes for GPT 6 Luna, Claude Haiku 5.5 and MAI Transcribe 2.5](docs/readme/ordin-ai-models.png)](docs/readme/ordin-ai-models.png)

<details>
<summary>Before using client files · Zero data retention and US servers</summary>

**Retention.** [ZDR](https://vercel.com/docs/ai-gateway/security-and-compliance/zdr) limits requests to providers that agree to discard prompts and responses after processing. Check account eligibility and temporary caching terms.

**US servers.** Vercel offers [US hosting](https://vercel.com/docs/ai-gateway/security-and-compliance/regional-hosting) and [US model processing](https://vercel.com/docs/ai-gateway/security-and-compliance/regional-inference) separately. On paid Pro or Enterprise, use **Gateway Settings → Location → Regions → Custom** to restrict model processing to the US. Ordin uses the global gateway address, so requiring a US-only endpoint can block requests. Verify each model before sending client files. Vercel lists US processing for GPT 6 Luna and Claude Haiku 5.5. MAI Transcribe 2.5 has ZDR, but its US processing location is unconfirmed.

</details>

<details>
<summary>How the first extraction estimate works</summary>

| One hour of media | Example at Vercel base rates | Estimated cost |
| --- | --- | ---: |
| [MAI Transcribe 2.5](https://vercel.com/ai-gateway/models/microsoft/mai-transcribe-2.5) | 3,600 seconds × $0.00002778 | $0.10 |
| [Claude Haiku 5.5](https://vercel.com/ai-gateway/models/anthropic/claude-haiku-5.5) for video | 720 frames at five-second intervals, assuming 1 million input tokens at $0.10/million and 200,000 output tokens at $0.50/million across small requests | $0.20 |
| Video including speech | Transcription plus visual analysis | **$0.30** |

At those rates, ten similar hours would be about **$1 for audio alone** or **$3 for video including audio**. These are illustrative USD estimates for the initial pass only. Frame detail, longer prompts, retries, model changes, plan fees and regional controls can raise costs. Check **Settings → AI account → Costs and usage** and your provider’s bill.

</details>

You can also sign in with ChatGPT or OpenRouter, or connect another supported API account. Some chat providers require a separate transcription service. See the [account guide](docs/user-guide.md#connect-a-model).

## Privacy and cost

- **Local workspace.** Search indexed text on your computer. Keep linked originals available and back up both the Ordin profile and the source files. Review saved instructions under **Settings → What Ordin remembers**.
- **AI processing.** Depending on the task, your chosen services can receive questions, chat history, excerpts, attachments, rendered pages, photographs, audio and video frames. Adding a recording to Tools starts processing. ZDR means zero data retention on eligible routes. Content still travels to the provider. Check current route availability, retention terms and your firm’s policy before using client material.
- **Usage.** Check **Settings → AI account → Costs and usage**. The optional automatic reading budget can pause background reading per case. Chat can still incur charges. Your provider determines the final bill.
- **Attorney review.** Compare citations, transcripts, speaker labels, AI findings and drafts with the originals before relying on them. A search can miss material that has yet to be read.

[Privacy and data flow](https://useordin.com/privacy) · [Desktop guide](docs/user-guide.md) · [Interactive demo](https://useordin.com/demo)

## Build from source

Install [Node.js 22.23.2](https://nodejs.org/) for your architecture. The repository includes Yarn. The first build downloads dependencies and packages the desktop app for your system.

```bash
git clone https://github.com/utusmant-jpg/OrdinAi.git
cd OrdinAi
npm run windows:build
npm run windows:start
```

The historical `windows:build` command defaults to the host platform. For Windows ARM64, use `npm run windows:build -- --platform win32 --arch arm64`. On Linux, add FFmpeg and ffprobe to your path for recordings. Build macOS packages on a Mac with Xcode Command Line Tools and NASM on Intel. Keep the packaged runtime files together.

Run `npm run typecheck` and `npm run lint` after the build. See [Windows signing and installer packaging](docs/windows-signing.md) for publishing instructions.

## License

Ordin is free and open source under the [GNU Affero General Public License v3.0](LICENSE).

Ordin uses portions of the [AFFiNE frontend](https://github.com/toeverything/AFFiNE) under the [MIT license](app/LICENSE-MIT). See [third-party licensing](app/LICENSE) for attribution. The office engine is [OfficeCLI](https://github.com/iOfficeAI/OfficeCLI) (Apache-2.0). Geist and TikTok Sans use the SIL Open Font License 1.1.
