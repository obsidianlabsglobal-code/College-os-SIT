"""Turns the SHOT lines of a saved "Screens" run log into pictures: python3 -I scripts/read-shots.py run.log folder"""
import base64, collections, os, re, sys

log, folder = sys.argv[1:3]
os.makedirs(folder, exist_ok=True)
parts = collections.defaultdict(dict)
for line in open(log, encoding="utf-8", errors="replace"):
    found = re.search(r"SHOT ([a-z0-9-]+) (\d+)/(\d+) ([A-Za-z0-9+/=]+)", line)
    if found:
        parts[found[1], int(found[3])][int(found[2])] = found[4]
    elif re.search(r"VITALS |HOME |MOVED |SHOT-FAILED ", line):
        print(line[line.index(next(w for w in ("VITALS", "MOVED ", "HOME ", "SHOT") if w in line)):].strip())
for (name, count), pieces in parts.items():
    if len(pieces) == count:
        open(os.path.join(folder, name + ".jpg"), "wb").write(base64.b64decode("".join(pieces[i] for i in range(1, count + 1))))
    else:
        print("incomplete", name, len(pieces), count)
