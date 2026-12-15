<p align="center"><img src="docs/brand/png/ordin-icon-128.png" width="60" alt=""></p>
<h1 align="center">Ordin</h1>
<p align="center"><strong>Review criminal discovery on your desktop.</strong><br>
Find the words that matter, open the original and take a cited draft to your next hearing.</p>
<p align="center"><a href="https://useordin.com/demo"><strong>Try the case demo</strong></a> &nbsp;·&nbsp; <a href="https://useordin.com/#download">Get Ordin</a> &nbsp;·&nbsp; <a href="docs/readme/sample-video.pdf">Read a video report</a> &nbsp;·&nbsp; <a href="docs/user-guide.md">User guide</a></p>

> **“When does the driver object to the search? Quote the words and give the timestamp.”**

Drop a video into **Quick chat**. In this example, Ordin finds the objection about 14 seconds in. Play that moment beside the answer, follow the transcript and check what happened next.

[![Ordin Quick chat answering a question about consent with Oak Street stop.mp4 and its transcript open beside the conversation](docs/readme/ordin-quick-chat.png)](docs/readme/ordin-quick-chat.png)

Ordin gives criminal defense teams a place to review reports, recordings, photographs and witness statements together. Your case index lives on your computer. You choose the AI services that receive material for analysis. **Ordin is open source and charges no seat, case or recording fees.** AI providers can charge for usage.

[Get started](#get-started) · [Recording tools](#recording-tools) · [Case walkthrough](#case-walkthrough) · [AI models](#ai-models) · [Privacy and cost](#privacy-and-cost) · [Build from source](#build-from-source)

## Get started

[**Windows downloads and availability**](https://useordin.com/#download) · [GitHub Releases](https://github.com/utusmant-jpg/OrdinAi/releases) · [Public source](https://github.com/utusmant-jpg/OrdinAi)

Windows installers are in testing pending publisher verification. You can [try a fictional case in your browser](https://useordin.com/demo) without an account or [build the desktop app](#build-from-source) today. In Windows, **Settings → System → About → System type** tells you which edition to choose. Use **x64** for Intel or AMD and **ARM64** for Snapdragon and other Arm PCs. Setup offers a desktop shortcut.

| What you have | Where to start | What you can do |
| --- | --- | --- |
| One exhibit or a few related files | **Quick chat → Attach** | Ask about a video, compare two documents or check a spreadsheet. Reopen the conversation in History. |
| Calls, interviews or footage | **Tools** | Queue recordings and export a separate PDF for each file. |
| A discovery production | **All cases → New case** | Add files or folders, check reading progress, compare accounts, save findings and prepare drafts. |

For AI features, connect an account in **Settings → AI account**. [See our model recommendations](#ai-models) before adding client material. The screenshots and PDFs here use fictional case files and synthetic recordings. Select any image to enlarge it, or [browse all 23 screenshots in one PDF](https://useordin.com/desktop/ordin-guide.pdf).

## Recording tools

### Audio transcription

Drop several calls or interviews into **Tools → Audio transcription**. Each PDF includes the filename, duration, source hash, timestamps and speaker labels when available. The queue runs one recording at a time while you keep working. Save one report or use **Save all ready PDFs**.

[![Two audio files in Tools with Radio dispatch being processed and Witness statement queued](docs/readme/ordin-tools-queue.png)](docs/readme/ordin-tools-queue.png)

[**Open the dispatch transcript**](docs/readme/sample-audio.pdf) · [**Open the witness transcript**](docs/readme/sample-witness.pdf) · [See the finished queue](docs/readme/ordin-tools-audio.png)

### Video analyzer

Choose **Video analyzer** for a chronological account of speech and visible events, a transcript when audio is available, and notes on each sampled frame. In the [**five-page sample report**](docs/readme/sample-video.pdf), you can follow the exchange on page one and inspect the individual observations that follow.

| [![Video analysis in progress while both audio reports are available](docs/readme/ordin-tools-video.png)](docs/readme/ordin-tools-video.png) | [![Three completed files with individual and batch PDF export controls](docs/readme/ordin-tools-ready.png)](docs/readme/ordin-tools-ready.png) |
| --- | --- |
| **Watch progress** as the video runs alongside completed jobs. | **Save the batch** as individual PDFs in a folder you choose. |

The example covers 17 sampled frames in a 20-second clip. Sampling can miss a brief event. [Seek to the exchange in the player](docs/readme/ordin-quick-seek.png) to check the words, speaker and timing against the original. In case recordings, you can correct speaker labels while preserving the original transcription.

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

Our recommended starting point is **Vercel AI Gateway (ZDR)**. In **Settings → AI account**, choose **Use an API key**, connect Vercel AI Gateway and open **Choose models yourself**. Select the routes marked **ZDR** for the tasks below.

| Task | Recommended model | Model ID |
| --- | --- | --- |
| Audio, including speech in video | **MAI Transcribe 2.5** | `microsoft/mai-transcribe-2.5` |
| Chat, writing and comparisons | **GPT 6 Luna** | `openai/gpt-6-luna` |
| Pages, photos, sampled video frames and file review | **Claude Haiku 5.5** | `anthropic/claude-haiku-5.5` |

GPT 6 Luna and Claude Haiku 5.5 are alternatives for visual analysis and general work where your account offers them. Use **More model choices** to set file review and case overview separately. Check [Reading your files](docs/readme/ordin-reading.png) before turning on automatic reading.

[![Ordin’s AI account screen with Vercel AI Gateway ZDR routes for GPT 6 Luna, Claude Haiku 5.5 and MAI Transcribe 2.5](docs/readme/ordin-ai-models.png)](docs/readme/ordin-ai-models.png)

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

The desktop shell builds on [AFFiNE](https://github.com/toeverything/AFFiNE), which retains its [license](affine/LICENSE) and [MIT notice](affine/LICENSE-MIT). The office engine is [OfficeCLI](https://github.com/iOfficeAI/OfficeCLI) (Apache-2.0). Geist and TikTok Sans use the SIL Open Font License 1.1.
