# Carson's Personal Palantir

Tap Start, get a full-screen camera with Flip and Scan buttons. Tap Scan: it says "Scanning.", looks for a known face, then says "Target identified.", the name, and a line. Unknown faces get "Target unknown."
Plain HTML/CSS/JS, no build step. Face detection and recognition run on-device with [face-api.js](https://github.com/vladmandic/face-api); model weights are bundled in `models/`.

## Privacy

- Everything stays on the device. Nothing is uploaded.
- People are built in as `presets.json`: 128-number face descriptors, never photos. `.gitignore` blocks images and the `faces/` photo folders.
- Only scan people who agreed to it.

## Add or update a person

1. Put photos in `faces/<name>/` (local only, gitignored). Clear, front-facing, varied light works best.
2. Run `python3 -m http.server 8123` and open http://localhost:8123/tools/make-presets.html. It logs a score per photo and the descriptors it made.
3. Put the descriptors in `presets.json` as `{"id","name","kind","descriptors"}`. `kind` is `me` (compliment) or `friend` (drone strike line). Lines live in `roasts.json`.
4. Bump `VERSION` in `sw.js`, commit, push.

## Add to iPhone home screen

1. Open the site URL in **Safari**.
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Launch it once while online so the app and models cache; it then works offline.

## Robot voice

`voice/` holds ElevenLabs mp3 clips for the fixed phrases and each name (`make-voice.sh` can regenerate them; needs `ELEVENLABS_API_KEY` in your environment, never commit it). A sentence without a full set of clips falls back to the phone's built-in voice.

## Updating

Bump `VERSION` in `sw.js` after changing app files, or installed copies keep the cached version.
