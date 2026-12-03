# Face Roaster

Phone camera recognizes enrolled faces, says their name, and roasts them. Carson gets compliments instead.
Plain HTML/CSS/JS, no build step. Face detection and recognition run on-device with [face-api.js](https://github.com/vladmandic/face-api); model weights are bundled in `models/`.

## Privacy

- Face data (128-number descriptors, never photos) lives only in your browser's IndexedDB.
- Nothing is uploaded. `.gitignore` blocks images and descriptor files from being committed.
- Only enroll people who agreed to it. **Enroll > Erase all data** wipes everything.

## Enroll friends

1. Open the app, tap **Start** (this unlocks speech and the camera).
2. Go to **Enroll**, type a name, pick **Friend** (or **Me** for yourself).
3. Tap **Capture** 3-5 times, varying angle and lighting, or use **Upload** for existing photos. Only the face fingerprint is kept.
4. Tap **Save person**. Saving the same name again adds more photos.
5. Go to **Scan** and point the camera at them.

Tuning: if friends are missed, raise the **Match threshold** slider; if people get mixed up, lower it. Edit lines in **Roasts** (`{name}` is replaced; defaults live in `roasts.json`).

## Add to iPhone home screen

1. Open the site URL in **Safari** (must be Safari).
2. Tap **Share**, then **Add to Home Screen**, then **Add**.
3. Launch it once while online so the app and models cache; it then works offline.

## Run locally

```bash
python3 -m http.server 8123
```

Open http://localhost:8123 (camera needs HTTPS or localhost).

## Updating

Bump `VERSION` in `sw.js` after changing app files, or installed copies keep the cached version.
