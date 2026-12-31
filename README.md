# Bunmine

A local video player and media library for Japanese sentence mining. Bunmine finds Japanese subtitles, highlights known words, and attaches audio and screenshots to Anki cards.

## Requirements

- Python 3.13
- Node.js 22.13 or later in the 22 series, or Node.js 24
- FFmpeg and FFprobe on `PATH`
- Anki with AnkiConnect for card updates

Run `ffmpeg -version` and `ffprobe -version` in the terminal you use to start Bunmine.
If either command fails, add the directory with both executables to `PATH`, reopen the terminal and repeat the checks.

## Setup

1. Install the dependencies:

   ```powershell
   npm ci
   py -m pip install -r requirements.txt
   ```

2. Copy `.env.example` to `.env` in the project directory.
3. Set the two required paths in `.env`:

   ```dotenv
   ANKI_MEDIA_DIR=C:\Users\User\AppData\Roaming\Anki2\UserName\collection.media
   MEDIA_LIBRARY_DIR=D:\Anime
   ```

   Use the media directory for your Anki profile. Use your video library directory for the second path. Startup fails if either variable is absent. The application can write subtitles beside your videos and media into your Anki profile.

4. Start the server:

   ```powershell
   py server.py
   ```

   On Windows, `bunmine.bat` runs the same command from its own directory. Keep the server window open.

5. Open `http://127.0.0.1:5000/` in your browser. Use the port from `.env` if you changed it.

See the [mobile playback and scene review guide](docs/mobile-player.md). For another device on the same local network, replace `127.0.0.1` with the server computer's LAN IPv4 address. Allow Python through Windows Firewall on private networks if prompted. The server accepts connections on all network interfaces. Use a trusted network because the app has no login. Use localhost on the server for administration and Anki. Playback tries the original first and can repack selected streams as a temporary MP4 without transcoding.

On Linux or macOS, use `python3` instead of `py`. The npm test commands select Python for the current platform.

## Player controls

Mouse wheel up/down over the video changes playback volume in 5% steps. In **Settings > Shortcuts**, select the Volume up or Volume down field and press a key or turn the wheel to reassign it. Changes save automatically; Restore default shortcuts restores the wheel controls.

## Vocabulary and export

Open **Settings > Anki Integration** with Anki running. Select a note type and choose a field for each export value. You can still type a name or leave a field blank for automatic matching. Selecting a note type only changes the suggestions. Bunmine checks the fields on the actual note during export.

After you mark a new word as known in Player or Tools, click **Undo** within ten seconds to remove that addition. An existing entry has no undo action. The button applies to this insertion only and requires the same server session.

To save a scene without leaving the library, open **Tools > Recommendations**, set the first episode and the number of episodes, then click **Save candidate**. Review the saved scene in Player. See [recommendations](docs/mining-recommendations.md) for the optional frequency dictionary.

See [backup and recovery](docs/backup.md) before moving Bunmine. Browser study plans require a separate export.

## Optional settings

To skip folders during a library scan, create a UTF-8 file named `.bunmineignore` in `MEDIA_LIBRARY_DIR`. Put one folder path relative to the library root on each line. Keep spaces in folder names and use no quotes.

```text
# Archive folders
Hidamari Sketch
Series/Bonus Episodes
```

Bunmine skips each listed folder and its subfolders. Use exact paths. Lines that start with `#` are comments. A `.bunmineignore` file inside a subfolder also skips that whole subfolder.

The catalog hides a show when all its video paths are in excluded folders. If a show has only subtitles, Bunmine checks those paths. To show it again, remove the exclusion and reload the catalog. Bunmine keeps your progress.

Set the word audio field in the player settings to use a custom name. Leave any export field name empty to select a common name from the card. This applies to pictures, sentence audio, word audio, sentences, and sentences with furigana. An explicit name takes priority. If that field is absent, the update reports an error before it creates media. Each export field must use a different card field.

Card updates keep existing word audio. If the word audio field has no recording, Bunmine creates an MP3 with the Japanese Nanami voice through edge-tts. Common word audio names include WordAudio, AudioWord, ExpressionAudio, VocabularyAudio, Audio, 音声, and 単語音声. The search ignores case, spaces, hyphens, and underscores. Synthesis needs internet access and sends the word text to Microsoft. Bunmine stores generated audio in the Anki media directory and reuses it for the same word. If synthesis fails, the card update reports an error and can be retried.

The application reads `.env` from the project directory. Existing environment variables take precedence. Do not commit `.env` or API tokens.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | Local server port |
| `ALLOWED_ORIGIN` | Unset | Browser origin allowed by the server |
| `PLAYER_SERVER_BASE_DIR` | Project directory | Directory that contains `frontend` |
| `PLAYER_SERVER_DATA_DIR` | `<base>/data` | Database, uploads, covers, and word caches |
| `JIMAKU_API_TOKEN` | Empty | Required for Jimaku subtitle search and download |
| `SUBPROCESS_TIMEOUT_SECONDS` | `600` | Maximum duration for FFmpeg and npm commands |
| `COVER_MAX_BYTES` | `10485760` | Maximum downloaded cover size |
| `COVER_ALLOWED_HOSTS` | AniList and Kitsu hosts | Comma-separated cover host allowlist |
| `BUNMINE_SKIP_FRONTEND_BUILD` | Unset | Set to `1` only when browser assets are already built |

Leave `PLAYER_SERVER_BASE_DIR` unset for a normal checkout. Change the data directory alone if you want to store application data elsewhere. Set automatic Anki refresh in the player settings. Manual refresh does not delay the automatic schedule.

## Development

```powershell
npm run build
npm run check
```

The build removes stale files from `dist`, compiles modules into `dist/esm`, and creates `dist/js/player.js` and `dist/js/library.js`. The browser loads media-captions separately and requests [Sudachi analysis](docs/morphology-refactoring.md) from Flask. Startup reuses a build when its inputs and outputs match.

`npm run check` runs Ruff, TypeScript, frontend tests, and Python tests. Frontend tests import modules directly and use the page HTML through jsdom. They do not test browser layout or real Anki connections.

The TypeScript configuration uses strict mode. The standard type check covers the strict rules.

### Development rules

- **Feature scope:** Any new feature must support at least one of three workflows: watching content, selecting good lines, or creating Anki cards faster.
- **Hygiene:** Check for obsolete code and update related documentation whenever you make changes.

### Manual verification checklist

After significant changes, verify the core workflows in a running browser session alongside `npm run check`:

1. **Library & playback:** Scan or reload the library, open an episode, and verify video playback with subtitle rendering.
2. **Line selection:** Check word highlighting, lookup, marking words as known, and coverage/candidate views.
3. **Anki export:** Export a line (sentence, audio, and screenshot) and confirm the card updates cleanly in Anki.

## Documentation

- [Roadmap](NEXT.md)
- [Backup and recovery](docs/backup.md)
- [Study plans and Anki Reposition](docs/vocabulary-preparation.md)
- [Mining recommendations](docs/mining-recommendations.md)
- [Performance measurements](docs/performance-profile.md)
- [Subtitle pipeline](docs/subtitle-pipeline.md)
- [On-demand Japanese transcription: setup and workflow](docs/asr-on-demand.md)
- [ASR model evaluation and design](docs/asr-evaluation.md)
- [Backend architecture](docs/backend-architecture.md)
- [Deferred mining workflow](docs/mining-candidates.md)
- [Lexical analysis](docs/lexical-analysis-guidelines.md)
- [Vocabulary coverage](docs/vocabulary-coverage.md)
- [UI guidelines](docs/ui-guidelines.md)

Generated assets, local data, `.env`, and the root `repomix-output.xml` stay outside Git.

Fonts remain in the repository so offline rendering stays unchanged. A download script needs verified sources, version checks, and a license review before it can replace these files.
