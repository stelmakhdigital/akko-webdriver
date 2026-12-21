#!/bin/bash
# Parallel segmented downloader for throttling CDN (per-connection cap).
# Usage: dl_akko.sh  (runs until akko_cloud_v4_win.zip is complete)
URL="https://file.akkogear.com/Akko_Cloud_v4_setup_372.2.35_WIN20260920.zip"
OUT="akko_cloud_v4_win.zip"
cd "$(dirname "$0")"
TOTAL=$(curl -s --max-time 30 -A "Mozilla/5.0" -r 0-0 -D - -o /dev/null "$URL" | grep -i content-range | grep -oE '[0-9]+$' | head -1)
[ -z "$TOTAL" ] && TOTAL=85283644
N=32
SEG=$(( (TOTAL + N - 1) / N ))
mkdir -p parts
fetch_seg() {
  local i=$1 s e
  s=$((i*SEG)); e=$((s+SEG-1))
  for try in $(seq 1 300); do
    local f="parts/p$(printf %02d $i)" cur have
    have=$(stat -c%s "$f" 2>/dev/null || echo 0)
    [ "$have" -ge "$((e - s + 1 > TOTAL - s ? TOTAL - s : e - s + 1))" ] && return 0
    cur=$((s+have))
    # дописываем остаток сегмента; сервер вернёт меньше, если дошёл до EOF файла
    curl -s --max-time 120 -A "Mozilla/5.0" -r ${cur}-${e} --output - "$URL" >> "$f" || true
    have=$(stat -c%s "$f" 2>/dev/null || echo 0)
    [ "$have" -ge "$((e - s + 1 > TOTAL - s ? TOTAL - s : e - s + 1))" ] && return 0
    sleep 3
  done
}
pids=()
for i in $(seq 0 $((N-1))); do fetch_seg $i & pids+=($!); done
wait
# собираем; хвостовые сегменты короче SEG (упёрлись в EOF) — склейка по порядку ок
cat $(printf 'parts/p%02d ' $(seq 0 $((N-1)))) > "$OUT".tmp
mv "$OUT".tmp "$OUT"
python3 - "$OUT" <<'EOF'
import sys, zipfile
try:
    z = zipfile.ZipFile(sys.argv[1]); print("ZIP_OK", len(z.namelist())); sys.exit(0)
except Exception as e: print("ZIP_BAD", e); sys.exit(1)
EOF
[ $? -eq 0 ] && echo COMPLETE > akko_dl.status || echo PARTIAL > akko_dl.status
