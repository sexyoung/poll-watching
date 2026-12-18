#!/bin/bash
# Prepare silent, native-scale, lossless H.264 clips for real-time playback.
set -eu
mkdir -p "$1"
clip() {
  dst=$1
  shift
  ffmpeg -nostdin -loglevel error -n -threads 3 "$@" -map 0:v:0 -an -pix_fmt yuv420p -r 30 -fps_mode cfr \
    -c:v libx264 -threads 4 -preset ultrafast -qp 0 -movflags +faststart "$dst"
}
clip "$1/quick.mp4" -ss 1400 -display_rotation 0 -noautorotate -i videos/new/fucose0725.mp4 -t 100 -vf crop=960:720:960:0
clip "$1/late.mp4" -ss 1820 -display_rotation 0 -noautorotate -i videos/new/fucose0725.mp4 -t 80 -vf crop=960:720:960:0
clip "$1/phone.mp4" -ss 45 -i videos/IMG_1684.MOV -t 45
if [ "${2:-}" = '--extra' ]; then
  clip "$1/check1.mp4" -ss 1300 -display_rotation 0 -noautorotate -i videos/new/fucose0725.mp4 -t 100 -vf crop=960:720:960:0
  clip "$1/check2.mp4" -ss 1700 -display_rotation 0 -noautorotate -i videos/new/fucose0725.mp4 -t 100 -vf crop=960:720:960:0
fi
