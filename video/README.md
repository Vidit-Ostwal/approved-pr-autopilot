# PR Shepherd launch film

Deterministic motion-graphics render: `scene.html` is a pure function of time `t` (reuses the dashboard's real CSS, markup and logo),
`audio.mjs` synthesises the score and SFX from the same cue timeline in `timeline.js`.

```bash
npm install                 # puppeteer-core + ffmpeg-static (uses your installed Google Chrome)
node audio.mjs              # -> score.wav
node render.mjs             # -> frames/ (3060 frames, 1080p60). FPS=30 WORKERS=5 are overridable
node_modules/ffmpeg-static/ffmpeg -y -framerate 60 -i frames/f%05d.jpg -i score.wav \
  -af loudnorm=I=-14:TP=-1.5:LRA=11 -c:v libx264 -preset slow -crf 15 -pix_fmt yuv420p \
  -movflags +faststart -c:a aac -b:a 256k -shortest pr-shepherd-launch.mp4
node shoot.mjs 12.5 20 31   # screenshot individual timestamps while iterating
```
