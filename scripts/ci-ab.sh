# Throwaway: every variant on the same machine, order rotated by replica.
CHROME=/usr/bin/google-chrome
SHELL_BIN=$(find ~/.cache/ms-playwright \( -name headless_shell -o -name chrome-headless-shell \) -type f | head -1)
one() { # name script browser jobs fast
  rm -rf test-results
  BROWSER_PATH=$3 VISUAL_JOBS=$4 FAST=$5 python3 scripts/ci-diag.py "$1" node scripts/$2 > run.log 2>&1 || echo "DIAG FAILED $1"
  grep DIAG run.log
  python3 - "$1" <<'P'
import json, hashlib, sys
r = json.load(open('test-results/visual/report.json'))
h = lambda x: hashlib.sha256(json.dumps(sorted(x, key=str), ensure_ascii=False).encode()).hexdigest()[:12]
print('DIAG   coverage', ' '.join(f'{k}={len(r[k])}:{h(r[k])}' for k in ('events', 'shots', 'checks', 'warnings', 'errors') if k in r))
P
  mkdir -p shots; rm -rf "shots/$1"; cp -r test-results/visual "shots/$1"
}
v0() { one main-chrome visual.base.mjs $CHROME; }
v1() { one main-shell visual.base.mjs $SHELL_BIN; }
v2() { one units4-shell visual.exp.mjs $SHELL_BIN 4; }
v3() { one units4-inpage-shell visual.exp.mjs $SHELL_BIN 4 1; }
v4() { one units4-inpage-chrome visual.exp.mjs $CHROME 4 1; }
v5() { one units6-inpage-shell visual.exp.mjs $SHELL_BIN 6 1; }
for i in 0 1 2 3 4 5; do v$(( (i + ${1:-0}) % 6 )); done
pip install -q --break-system-packages pillow
python3 -W ignore - <<'P'
import os
from PIL import Image, ImageChops
A = 'shots/units4-inpage-chrome'
for B in ('shots/units4-inpage-shell', 'shots/units4-shell'):
    same = 0; worst = []
    for f in sorted(x for x in os.listdir(A) if x.endswith('.png')):
        x, y = (Image.open(f'{d}/{f}').convert('RGB') for d in (A, B))
        if x.size != y.size: worst.append((1.0, f, 'size', x.size, y.size)); continue
        d = ImageChops.difference(x, y).convert('L'); n = sum(d.point(lambda v: v > 32).histogram()[1:])
        if not d.getbbox(): same += 1
        else: worst.append((round(n / (x.size[0] * x.size[1]), 5), f))
    worst.sort(reverse=True, key=lambda t: t[0]); print('DIAG pixels', A, 'vs', B, 'identical', same, 'differ', len(worst), 'share of pixels off by >32:', worst[:6])
P
