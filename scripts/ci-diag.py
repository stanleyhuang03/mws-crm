# Throwaway: run a command, report wall time, core use and CPU by process type.
import collections, os, subprocess, sys, time
H = os.sysconf('SC_CLK_TCK')
def stat():
    v = list(map(int, open('/proc/stat').readline().split()[1:9])); return v
def kind(c):
    if '--type=' in c: return c.split('--type=')[1].replace('\0', ' ').split()[0]
    if 'serve.mjs' in c: return 'server'
    if 'visual.' in c: return 'node'
    return 'browser' if ('chrome' in c or 'headless' in c) else 'other'
seen = {}; threads = {}
a = stat(); t = time.time(); p = subprocess.Popen(sys.argv[2:])
while p.poll() is None:
    for d in filter(str.isdigit, os.listdir('/proc')):
        try:
            c = open(f'/proc/{d}/cmdline').read(); k = kind(c)
            if k == 'other': continue
            for x in os.listdir(f'/proc/{d}/task'):
                s = open(f'/proc/{d}/task/{x}/stat').read(); n = s[s.index('(') + 1:s.rindex(')')]
                f = s[s.rindex(')') + 2:].split(); threads[k, d, x, n] = (int(f[11]) + int(f[12])) / H
        except (OSError, IndexError, ValueError): pass
    time.sleep(0.5)
wall = time.time() - t; b = stat(); d = [y - x for x, y in zip(a, b)]
by = collections.Counter(); top = collections.Counter()
for (k, pid, x, n), v in threads.items(): by[k] += v; top[k, pid if k != 'renderer' else '', n] += v
cpu = open('/proc/cpuinfo').read(); model = cpu.split('model name')[1].split('\n')[0].strip('\t: ')
print(f'DIAG {sys.argv[1]} | exit {p.returncode} | wall {wall:.1f}s | cores {os.cpu_count()} {model} | busy {100 * (1 - (d[3] + d[4]) / sum(d)):.0f}% steal {100 * d[7] / sum(d):.0f}%')
print('DIAG   cpu-s', {k: round(v, 1) for k, v in by.most_common()}, 'total', round(sum(by.values()), 1))
print('DIAG   top', [(k[0], k[2], round(v, 1)) for k, v in top.most_common(6)])
sys.exit(p.returncode)
