# Reel music library

The AI editor adds background music only when the order's notes ask for it, picking a track by mood.
Music is ducked under the voice automatically.

## Adding tracks

1. Download tracks whose licence allows use in commercial videos without per-use fees
   (for example the Pixabay Music library: free for commercial use, no attribution needed).
   Keep a note of where each came from.
2. Put the `.mp3` files in this folder.
3. List each one in `manifest.json`:

```json
{
  "tracks": [
    { "id": "upbeat-1", "file": "upbeat-1.mp3", "mood": "upbeat", "title": "…", "source": "https://pixabay.com/music/…", "license": "Pixabay Content License" }
  ]
}
```

Moods are free text, but keep a small set so prompts map well: `upbeat`, `calm`, `cinematic`, `corporate`, `inspiring`, `chill`.
Aim for 3–4 tracks per mood. The worker reads the manifest on every render, so no restart is needed.

Tracks under 60 seconds are looped for longer edits; 2–3 minute tracks sound best.
