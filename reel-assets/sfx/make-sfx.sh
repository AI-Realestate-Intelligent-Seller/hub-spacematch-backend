#!/usr/bin/env sh
# Regenerates the bundled sound effects. They are synthesized with ffmpeg (no third-party audio, so no licence to track).
# Usage: sh reel-assets/sfx/make-sfx.sh   (needs ffmpeg on PATH)
set -e
cd "$(dirname "$0")"
F="ffmpeg -hide_banner -loglevel error -y"
$F -f lavfi -i "anoisesrc=color=pink:d=0.6:a=0.6" -af "bandpass=f=1100:w=1600,afade=t=in:d=0.28,afade=t=out:st=0.28:d=0.32,volume=1.6" -ar 44100 -ac 1 whoosh.wav
$F -f lavfi -i "anoisesrc=color=white:d=0.3:a=0.5" -af "bandpass=f=2600:w=2200,afade=t=in:d=0.08,afade=t=out:st=0.1:d=0.2" -ar 44100 -ac 1 swipe.wav
$F -f lavfi -i "aevalsrc=0.8*sin(2*PI*(500+900*exp(-30*t))*t)*exp(-22*t):d=0.2:s=44100" -ac 1 pop.wav
$F -f lavfi -i "aevalsrc=(random(0)*2-1)*exp(-280*t):d=0.05:s=44100" -af "highpass=f=1800,volume=2" -ac 1 click.wav
$F -f lavfi -i "aevalsrc=0.45*sin(2*PI*1318*t)*exp(-3.5*t)+0.3*sin(2*PI*1975*t)*exp(-4.5*t)+0.15*sin(2*PI*2637*t)*exp(-6*t):d=1.4:s=44100" -ac 1 chime.wav
$F -f lavfi -i "aevalsrc=0.6*sin(2*PI*988*t)*exp(-6*t)+0.2*sin(2*PI*1976*t)*exp(-9*t):d=0.9:s=44100" -ac 1 ding.wav
$F -f lavfi -i "aevalsrc=0.95*sin(2*PI*(45+70*exp(-18*t))*t)*exp(-5*t):d=0.8:s=44100" -af "lowpass=f=900" -ac 1 impact.wav
$F -f lavfi -i "aevalsrc=0.35*sin(2*PI*(180+700*t*t)*t)*min(1\,t*1.5):d=1.3:s=44100" -af "afade=t=out:st=1.1:d=0.2" -ac 1 riser.wav
$F -f lavfi -i "aevalsrc=0.5*sin(2*PI*1500*t)*exp(-60*t):d=0.08:s=44100" -ac 1 tap.wav
