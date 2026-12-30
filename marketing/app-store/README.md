# App Store page

The pictures and texts of ReadAware's page in the App Store, for iPhone and
iPad, in the app's twelve languages. Korean, Brazilian Portuguese, Italian and
Turkish have their texts and captions but no captures yet. The pictures follow
the ones on the website: real screens in drawn devices, with the people of Hugh
Thomson's 1894 *Pride and Prejudice* ([illustrations](../illustrations/README.md)),
drawn with the same pen ([`pen.js`](../pen.js)).

| File | |
| --- | --- |
| `listing.json` | Name, subtitle, description, keywords and addresses, by App Store language |
| `captions.js` | The two lines over each picture |
| `picture.html` | Draws one picture, for example `picture.html#ja/iphone-read` |
| `render.sh` | `./render.sh en ja` draws the twelve pictures of each language into `out/`, with a contact sheet of each device |
| `connect.ts` | Puts texts and pictures in App Store Connect, and shows what is there. It never submits a version |
| `review-notes.txt` | What App Review is told about plans, plugins, AI and network access |

App Store Connect takes `en-US`, `fr-FR`, `de-DE` and `es-ES`; folders here use
the app's own language names. A picture has to be exactly 1320 x 2868 (iPhone
6.9-inch) or 2064 x 2752 (iPad 13-inch). Apple scales them for smaller devices.

## The captures

`captures/<lang>/` holds the screens, which are too large for the repository:

- `iphone-{shelf,reader,chat,agent,notes,appearance-dark}.png` from the iPhone 17
  Pro Max simulator, 1320 x 2868.
- `ipad-{shelf,reader,chat,agent,notes,reader-dark}.png` from the iPad Pro 13-inch
  simulator, 2064 x 2752.

They are `simctl io screenshot` captures of a development build, driven with
Understudy through `apps/desktop/e2e/mobile.ts`, and are not retouched. What makes
them look right:

- Launch with `-AppleLanguages (<lang>) -AppleLocale <locale>`. The date in the
  iPad's status bar is in the simulator's own language: set that too and restart it.
- `simctl status_bar override --time 9:41` and a full battery and signal.
- Page color Light, never Cream or Sepia, which look yellow on the white page.
- Books in the public domain, most of them in the picture's language: Project
  Gutenberg, and Wikisource for Russian, Japanese and Chinese.
- One marked line in each of five books, three of them with a note. The dates of the
  notes were spread over three weeks in the demo's own database.
- Each question to the assistant was asked for real, and the answer is the model's
  own (DeepSeek V4.1 Flash). Read every answer before using it, and ask again when it
  gets a fact, a date or its grammar wrong: some took four.
