#!/bin/bash
# Generates the voice clips in ./voice with ElevenLabs. Run it yourself in a terminal:
#   ./make-voice.sh                       (uses default names)
#   VOICE_ID=<id> ./make-voice.sh Abe Josh Tony Aiden Carson
# Needs ELEVENLABS_API_KEY in your environment. The key is never stored in this repo.
# Optional: ffmpeg adds a robotic effect (tweak EFFECT below).
set -e
: "${ELEVENLABS_API_KEY:?Set ELEVENLABS_API_KEY first}"
VOICE_ID="${VOICE_ID:-pNInz6obpgDQGcFmaJgB}"   # default: ElevenLabs "Adam", a deep male voice
EFFECT="highpass=f=120,aecho=0.8:0.88:8:0.35,tremolo=f=60:d=0.3"
NAMES=("$@"); [ ${#NAMES[@]} -eq 0 ] && NAMES=(Abe Josh Tony Aiden Carson)
mkdir -p voice

say() {  # say "<text>" <file-slug>
  local out="voice/$2.mp3" raw
  raw=$(mktemp).mp3
  curl -sf -X POST "https://api.elevenlabs.io/v1/text-to-speech/$VOICE_ID?output_format=mp3_44100_128" \
    -H "xi-api-key: $ELEVENLABS_API_KEY" -H "Content-Type: application/json" \
    -d "{\"text\":\"$1\",\"model_id\":\"eleven_multilingual_v2\",\"voice_settings\":{\"stability\":0.9,\"similarity_boost\":0.7}}" \
    -o "$raw" || { echo "FAILED: $1"; return 1; }
  if command -v ffmpeg >/dev/null; then ffmpeg -loglevel error -y -i "$raw" -af "$EFFECT" "$out"; else cp "$raw" "$out"; fi
  rm -f "$raw"; echo "made $out"
}

say "Scanning."            scanning
say "Target identified."   target-identified
say "Drone strike inbound." drone-strike-inbound
say "Target unknown."      target-unknown
for n in "${NAMES[@]}"; do
  slug=$(echo "$n" | tr 'A-Z' 'a-z' | sed 's/[^a-z0-9]\{1,\}/-/g; s/^-//; s/-$//')
  say "$n." "name-$slug"
done
echo "Done. Commit the voice/ folder and push."
