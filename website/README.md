# Website

The Somike website, published on GitHub Pages at
<https://eric-mr.github.io/somike/> by `.github/workflows/website.yml`. Plain
HTML, CSS and a little JavaScript; the build needs only Node.js 20 or newer.

```powershell
node website/build.mjs --serve       # preview on http://localhost:5800/somike/, rebuilds on reload
node website/build.mjs               # build/website, release data from release.json
node website/build.mjs --fetch-release   # with the release CI would pick on GitHub
```

The build fails on unknown `{{placeholders}}`, dead internal links and
headings that exist in only one language.

| Path | What |
|------|------|
| `src/pages/en`, `src/pages/de` | The pages. Both languages need the same headings (ids). |
| `src/mic.js` | The lettering microphone and the block letters of the logo, pure geometry |
| `src/demo.js` | The playable microphone at the top of the home page |
| `src/app-host.js` | Stands in for the C++ app, so the real interface (`src/app/ui`) runs on the home page and plays on the speakers |
| `src/window.js` | The window around that app: minimize, maximize, resize, close (sometimes it shatters) |
| `src/sounds.js` | Every sound of the website, made with Web Audio: no sound files |
| `src/style.css` | All styles |
| `src/assets` | Fonts (SIL Open Font License), pictures of the app, icons, link preview images |
| `release.json` | Release shown in local builds. CI asks GitHub for the newest final release instead (a pre-release only while there is none), so update this file only for local previews |
| `shots.mjs` | Makes the images in `src/assets` with headless Microsoft Edge |

## Design rules

- Three colours: sun `#ffcb1f` (paper), ink `#2b0b3f` (type, the microphone)
  and hot `#ff5c9d` (only for what is playing and one section).
- Two typefaces: Dela Gothic One for headings, Radio Canada for text. The logo
  and the microphone use their own block letters (`GLYPHS` in `src/mic.js`).
- Everything you press is a keycap, like the soundboard's hotkeys.
- Write plainly. No marketing words, no invented numbers, nothing the
  released version can't do. The docs describe the version on the download
  button.

## Images

The pictures of the app (shown while it loads, and what the window breaks
into) come from the website version of the app; the link preview images and
the PNG icon from pages the build writes:

```powershell
node website/build.mjs --serve       # keep running
node website/shots.mjs app           # demo-mic.webp, demo-sounds.webp
node website/shots.mjs social        # social*.png, search*.png, icon-192.png
```

`social*.png` (1200x630) is the preview in Discord and other apps.
`search*.png` (1200x1200) is the thumbnail suggested to Google, which crops
wide images to a square and advises against text in them.

## The app on the home page

`build/website/app/` is `src/app/ui` unchanged, with `app-host.js` loaded
before `app.js`. It answers the same messages as the WebView2 bridge of the
C++ app (`state`, `sb.*`), so a change to the app's interface shows up on
the website by itself. What the host does instead of the real thing:

- **Spotify** plays one of a few public-domain songs (folk songs and classical
  pieces, arranged in `sounds.js`), **Google Chrome** a short silly video and
  **Discord** a bit of a voice call, both with the speech synthesis of the
  browser. No recordings of anyone.
- The **soundboard** plays synthesized sounds, files dropped onto the window
  and free sounds searched live on Openverse (Myinstants doesn't allow
  websites to ask, so the website version leaves it out).
- Hotkeys work on the whole page, like global hotkeys in Windows.
- Setup, repair and removing are pretended; nothing is installed.

## Google

To find the site in Google Search Console, add it as a URL-prefix property,
choose the *HTML tag* method and paste its `content` value into
`GOOGLE_VERIFICATION` in `build.mjs`. Then submit
`https://eric-mr.github.io/somike/sitemap.xml`.

Google takes the [site name](https://developers.google.com/search/docs/appearance/site-names)
and the [icon](https://developers.google.com/search/docs/appearance/favicon-in-search)
of a result only from the root of the host (`https://eric-mr.github.io/`),
never from a subdirectory like `/somike/`. `robots.txt` also only counts
there. Nothing in this folder can change them: that takes a page at the root
(the repository `Eric-MR.github.io`) or a custom domain.

Search Console can show "Couldn't fetch" for a GitHub Pages sitemap that is
fine. Check it with *URL Inspection → Test live URL*. If that succeeds, request
indexing for the pages one by one; they don't need the sitemap.
