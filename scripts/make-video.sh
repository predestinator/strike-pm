#!/usr/bin/env bash
# Assembles demo/strike-demo.mp4 from the two Playwright recordings made by
# scripts/record.ts (part 1 before close, part 2 after close).
set -euo pipefail
cd /tmp/strike-video
F=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
FB=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf
card() {
  ffmpeg -v error -y -f lavfi -i "color=c=0x0d0f12:s=1280x800:d=$2:r=25" -vf \
    "drawtext=fontfile=$FB:text='$3':fontcolor=0xe8c468:fontsize=56:x=(w-text_w)/2:y=300,drawtext=fontfile=$F:text='$4':fontcolor=0xe8e6e1:fontsize=26:x=(w-text_w)/2:y=400,drawtext=fontfile=$F:text='$5':fontcolor=0x8b919b:fontsize=20:x=(w-text_w)/2:y=450" \
    -pix_fmt yuv420p "$1"
}
card intro.mp4 4 "Strike" "Price markets on the pm-AMM, settled by Pyth" "No one holds a resolution key"
card mid.mp4 4 "Five minutes later" "The SOL market has closed" "Pyth has published the next SOL/USD price. Anyone can settle."
card outro.mp4 5 "Strike" "Program 5AkioypH1XZz2vCGaVHraCZiTSdcGoL2eedtzJARKC7E" "Recorded on a local validator running the devnet pm-AMM, Metaplex and Pyth accounts"
for p in part1 part2; do
  ffmpeg -v error -y -i $p.webm -vf "fps=25,scale=1280:800,format=yuv420p" -c:v libx264 -preset veryfast -crf 23 $p.mp4
done
printf "file intro.mp4\nfile part1.mp4\nfile mid.mp4\nfile part2.mp4\nfile outro.mp4\n" > list.txt
ffmpeg -v error -y -f concat -safe 0 -i list.txt -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -movflags +faststart "$OLDPWD/demo/strike-demo.mp4"
