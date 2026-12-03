# Reel music library

Agents pick a track in the order form ("Music from our library", with a listen button), or the AI editor picks one by
mood when the notes ask for music. Music is ducked under the voice automatically.

Current library (2026-12-03): 24 tracks from Pixabay Music, 4 per mood (upbeat, calm, cinematic, corporate, inspiring,
chill), re-encoded to 128 kbps. Each track's source page is in manifest.json. Pixabay Content License: free for
commercial use, no attribution required, but tracks may never be offered for download on their own (they are only
ever mixed into an agent's reel; the listen link is for choosing).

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
