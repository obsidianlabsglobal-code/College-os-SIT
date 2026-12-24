#!/usr/bin/env python3
"""What really works: one maturity level per registry row, from repository facts, never from the registry's own word.

  python3 scripts/maturity.py [entrypoints.json]    writes docs/operation-nexus-ascension/feature-maturity.csv and entrypoints.csv

Level rules (each level needs every rule below it; a missing fact always lowers the level):
  L0  no source file of ours is found for the row, or the registry says Blocked.
  L1  a source file exists, but no page, route handler, action or worker reaches it.
  L2  a page, route handler, action or the worker reaches the source.
  L3  and the source reads or writes PostgreSQL.
  L4  and ALL of: a server-side permission check is found; a unit test linked to the row (`// covers: ID`, or named in the registry evidence)
      passed locally, uses PostgreSQL and contains a refused call; a browser test linked to the row runs in CI.
  L5  real people at SIT use it. Only maturity-overrides.csv can say so, with the source of the claim.
  L6  measured benefit at SIT, L7 approved for general use: nothing qualifies, and this script never writes them.
Hand checks go in docs/operation-nexus-ascension/maturity-overrides.csv (id, field, value, reason, evidence): they win over the rules, and
the reason is added to the limitation. The output is generated: change the overrides or the code, not the CSV.

Sources: files named in the registry evidence that exist (db/070 means db/070_*.sql), lib and app files with the ID in a comment, the
files behind the registry's evidence keys (R, X, C, ...) and, when none gives a lib or app file, the lib files imported by the row's own tests. "unknown" means not found by a script, not "absent".
Local evidence is the director's baseline at dc2fd23e: 305 unit test files in four databases, 934 passed, 0 failed, 0 skipped.
CI evidence is GitHub Actions run 49708196302 on dc2fd23e (reported to this lane, not fetched by it).
"""
import collections, csv, glob, importlib.util, json, os, re, subprocess, sys

BASE, RUN = "dc2fd23e", "49708196302"
OUT = "docs/operation-nexus-ascension"
# Browser tests that skip themselves in every CI job (a setting CI never turns on, or a browser it does not have).
NOT_IN_CI = {"tests/fee-review-record.e2e.ts"}
read = lambda p: open(p, encoding="utf8").read()

entry_file = sys.argv[1] if len(sys.argv) > 1 else None
data = json.loads(read(entry_file)) if entry_file else json.loads(subprocess.run(
    ["npx", "--no-install", "tsx", "scripts/audit-entrypoints.ts"], capture_output=True, text=True, check=True).stdout)
spec = importlib.util.spec_from_file_location("check_links", "scripts/check_links.py")
links = importlib.util.module_from_spec(spec); spec.loader.exec_module(links)
menu = set(re.findall(r'"(/[a-z][a-z/-]*)"', read("app/chrome.tsx")))
linked = links.linked | menu
route_of = lambda page: "/" + re.sub(r"/?page\.tsx$", "", page[4:])

code = {p: read(p) for p in glob.glob("lib/**/*.ts", recursive=True) + glob.glob("app/**/*.ts*", recursive=True)}
comment_ids = collections.defaultdict(set)
for path, text in code.items():
    for line in text.splitlines():
        if re.search(r"//|/\*|^\s*\*|\{/\*", line):
            for rid in re.findall(r"\b[A-Z]{2}-\d{3}\b", line): comment_ids[rid].add(path)
tests = {p: read(p) for p in glob.glob("tests/*.ts") + glob.glob("tests/tutor-browser/*.ts")}
covers = collections.defaultdict(set)
for path, text in tests.items():
    for m in re.finditer(r"^\s*//\s*covers:\s*(.+)", text, re.M):
        for rid in re.findall(r"[A-Z]+-\d{3}", m[1]): covers[rid].add(path)
imports = {p: {f"lib/{x}.ts" for x in re.findall(r'from "\.\./(?:\.\./)?lib/([\w/-]+)"', t)} & set(code) for p, t in tests.items()}
plumbing = {"lib/db.ts", "lib/scope.ts", "lib/auth.ts", "lib/assignments.ts", "lib/database-target.ts"}

reached_by = collections.defaultdict(set)
for p in data["pages"]:
    for f in p["reach"]: reached_by[f].add(p["file"])
for e in data["entryFiles"]:
    for f in e["reach"]: reached_by[f].add(e["file"])
pages = {p["file"]: p for p in data["pages"]}
worker = {"lib/schedules.ts", "lib/automation.ts", "lib/channel-delivery.ts", "lib/research-feeds.ts", "lib/retention.ts", "lib/lifecycle.ts"}
REFUSED = re.compile(r"\brejects\(|\bthrows\(|assert\.equal\(await [^;]*,\s*null|deepEqual\(await [^;]*,\s*\[\]")

# The registry's own evidence keys (its "Evidence keys" paragraph), as the files they stand for. Sources only: they never link a test to a row.
KEYS = {"R": ["lib/auth.ts", "lib/scope.ts", "lib/assignments.ts", "lib/connected.ts", "lib/institution.ts", "lib/reporting.ts", "lib/files.ts", "app/page.tsx", "app/admin/page.tsx"],
        "X": ["app/chrome.tsx", "app/workspace-navigation.tsx", "lib/preferences.ts", "app/page.tsx"], "C": ["lib/clubverse.ts", "lib/club-views.ts", "app/clubverse/page.tsx"],
        "A": ["lib/aura/tasks.ts", "app/aura/page.tsx"], "W2": ["lib/assignments.ts", "app/courses/[id]/page.tsx"], "B": ["lib/resource-booking.ts", "app/clubverse/booking/actions.ts"],
        "FQ": ["lib/faculty.ts", "app/faculty/mission-control.tsx", "app/grading/page.tsx"], "T": ["lib/transport/catalog.ts", "app/transport/page.tsx"]}

def expand(token):
    token = token.rstrip(".,;)")
    if re.fullmatch(r"db/\d{3}", token): return glob.glob(token + "_*.sql")
    if os.path.isfile(token): return [token]
    if os.path.isdir(token): return [f for f in glob.glob(token + "/**/*.ts*", recursive=True)] if token.startswith("app/") and token != "app/" else []
    return []

rows, domain = [], ""
for line in open("docs/NEXUS_MASTER_FEATURE_REGISTRY.md", encoding="utf8"):
    if line.startswith("## "): domain = line[3:].strip()
    m = re.match(r"\| ([A-Z]+-\d{3}) \| (.*?) \| (.*?) \| (.*?) \| (.*?) \|\s*$", line)
    if m: rows.append((domain, *m.groups()))
overrides = collections.defaultdict(dict)
if os.path.exists(f"{OUT}/maturity-overrides.csv"):
    for r in csv.DictReader(open(f"{OUT}/maturity-overrides.csv", encoding="utf8")): overrides[r["id"]][r["field"]] = r
unknown = set(overrides) - {r[1] for r in rows}
if unknown: sys.exit(f"Overrides for IDs that are not in the registry: {sorted(unknown)}")

out, counts = [], collections.Counter()
for domain, rid, capability, _, status, evidence in rows:
    named = [f for t in re.findall(r"\b(?:app|lib|db|tests|scripts)/[\w\[\]().*/-]*", evidence) for f in expand(t)]
    linked_tests = sorted(covers[rid] | {f for f in named if f.startswith("tests/")})
    unit = [t for t in linked_tests if t.endswith(".test.ts")]
    e2e = [t for t in linked_tests if t.endswith((".e2e.ts", ".spec.ts"))]
    # Runs every catalog agent of a student, teacher and head of department in the browser (its own header says what it covers).
    if re.match(r"AG(ST|FT|HD)-", rid): e2e.append("tests/aura-agents.e2e.ts")
    sources = sorted({f for f in named if not f.startswith("tests/")} | comment_ids[rid])
    if not any(f.startswith(("lib/", "app/")) for f in sources):
        sources = sorted(set(sources) | {f for key in re.findall(r"\b(?:W2|FQ|[RXCABT])\b", evidence[:12]) for f in KEYS[key] if f in code})
    from_tests = False
    if not any(f.startswith(("lib/", "app/")) for f in sources):
        guess = set().union(*(imports.get(t, set()) for t in unit)) - plumbing or set().union(*(imports.get(t, set()) for t in unit))
        sources, from_tests = sorted(set(sources) | guess), True
    lib = [f for f in sources if f.startswith("lib/")]
    direct = sorted({f for f in sources if f in pages})
    # A shared helper is reached by almost every page, so name the pages that import the source themselves when there are any.
    near = {p for f in lib for p in reached_by[f] if p in pages and re.search(r"lib/" + re.escape(f[4:-3]) + r'"', code[p])}
    via = sorted(near or {p for f in lib for p in reached_by[f] if p in pages}) if not direct else []
    routes = [route_of(p) for p in (direct or via)]
    entry = bool(direct or via or any(reached_by[f] for f in lib) or any(f in worker for f in lib) or any(re.search(r"/route\.ts$|actions", f) for f in sources)
                 or any(f.startswith("app/") for f in sources) or any(f in ("public/sw.js",) for f in sources))
    facts = [data["fileFacts"][f] for f in sources if f in data["fileFacts"]]
    has_db = any(f["reads"] or f["writes"] for f in facts)
    writes = any(data["fileFacts"][f]["writes"] for f in lib if f in data["fileFacts"]) or any(e["writes"] for e in data["entries"] if e["file"] in sources)
    permission = "yes" if any(f["role"] and f["tenant"] for f in facts) else "unknown"
    pg = [t for t in unit if re.search(r'lib/db"|from "pg"', tests[t])]
    denial = [t for t in pg if REFUSED.search(tests[t])]
    ci_browser = [t for t in e2e if t not in NOT_IN_CI]
    missing = []
    if not pg: missing.append("no linked PostgreSQL test")
    elif not denial: missing.append("linked tests refuse nobody")
    if not ci_browser:
        seen = sorted(t for t, text in tests.items() if t.endswith(".e2e.ts") and any(r != "/" and "[" not in r and re.search(re.escape(r) + r"[?`\"#]", text) for r in routes[:4]))
        missing.append("no linked browser test" + (f" (its page is opened by {seen[0]})" if seen else ""))
    if permission != "yes": missing.append("no permission check found by script")
    if status.startswith("Blocked") or not any(f.startswith(("lib/", "app/", "scripts/", "db/", "public/")) for f in sources): level = "L0"
    elif not entry: level = "L1"
    elif not has_db: level = "L2"
    elif missing: level = "L3"
    else: level = "L4"
    qualifier = re.match(r"^\w[\w -]*?\s*\((.*)\)\s*$|^[^(;]*;\s*(.*)$", status)
    limits = [x for x in ([(qualifier[1] or qualifier[2])[:240]] if qualifier else [])] + missing
    if from_tests and level != "L0": limits.append("sources taken from the row's tests")
    record = {"id": rid, "capability": capability, "domain": domain, "registry_status": re.split(r"[ (;]", status)[0],
        "source_files": " ".join(sources[:14]) + (f" (+{len(sources) - 14})" if len(sources) > 14 else ""),
        "page_routes": " ".join(f"{r}={'yes' if r in linked else 'no'}" for r in routes[:6]) + (f" (+{len(routes) - 6})" if len(routes) > 6 else ""),
        "writes_db": "yes" if writes else "no", "permission_check": permission, "unit_tests": " ".join(unit), "e2e_tests": " ".join(e2e),
        "evidence_local": f"passed at {BASE}" if unit else "none", "evidence_ci": f"run {RUN}" if unit or ci_browser else "none",
        "evidence_browser": f"CI chromium run {RUN}" if ci_browser else "none", "evidence_hosted": "none", "evidence_institution": "none", "level": level,
        "action": {"L0": "research", "L1": "integrate", "L2": "extend", "L3": "extend", "L4": "keep"}[level], "limitation": ""}
    for field, r in overrides[rid].items():
        if field not in record: sys.exit(f"{rid}: no such field {field}")
        record[field] = r["value"]
        if r["reason"] != "same hand check": limits.insert(0, f"Hand check: {r['reason']} [{r['evidence']}]")
    if re.fullmatch(r"L[67]", record["level"]): sys.exit(f"{rid}: nothing is {record['level']}")
    record["limitation"] = "; ".join(dict.fromkeys(limits))
    out.append(record); counts[record["level"]] += 1

with open(f"{OUT}/feature-maturity.csv", "w", encoding="utf8", newline="") as f:
    w = csv.DictWriter(f, list(out[0]), lineterminator="\n"); w.writeheader(); w.writerows(out)

# ---- Every entry point a browser can reach, with a verdict ----
HAND = {  # (file, name or *): verdict, why. Only for entries without a session, role and college check in their own code path.
    ("app/actions/session.ts", "*"): ("public by design", "sign-in and sign-out; password and code requests are rate limited in lib/auth.ts and answer the same for unknown emails"),
    ("app/actions/workspace.ts", "*"): ("ok", "stores only a workspace scope() has just confirmed from the session"),
    ("app/actions/push.ts", "unsubscribeGuardianPush"): ("ok", "removes only the signed-in account's own phone"),
    ("app/actions/club-records.ts", "affiliateMemberAction"): ("ok", "account from the session; a current, unexpired affiliation at that college is locked first (lib/club-affiliates.ts updateAffiliateMembership)"),
    ("app/driver/sw.js/route.ts", "*"): ("public by design", "static script, no data"), ("app/driver/manifest.webmanifest/route.ts", "*"): ("public by design", "static manifest"),
    ("app/.well-known/assetlinks.json/route.ts", "*"): ("public by design", "app link from the environment, 404 when unset"),
    ("app/api/version/route.ts", "*"): ("public by design", "deployment id only"), ("app/api/health/route.ts", "*"): ("public by design", "ok or unavailable, no records"),
    ("app/api/auth/[...all]/route.ts", "*"): ("public by design", "Better Auth's own handler with database rate limits"),
    ("app/api/cron/worker/route.ts", "*"): ("ok, secret", "404 without CRON_SECRET; constant-time bearer check; answers counts only"),
    ("app/api/transport/osmand/route.ts", "*"): ("ok, device key", "off unless live transport is on; 43-character device key, never taken from the address; no person signs in"),
    ("app/api/transport/boarding/route.ts", "*"): ("ok, device key", "off unless transport is on; bus board key; can report only a fixed list of kinds for its own trip"),
    ("app/api/transport/driver/route.ts", "*"): ("ok, phone session", "enrolled bus phone plus the driver's PIN session, same origin and size limits; every command resolves both again"),
}
with open(f"{OUT}/entrypoints.csv", "w", encoding="utf8", newline="") as f:
    w = csv.writer(f, lineterminator="\n")
    w.writerow(["kind", "name", "file", "line", "session", "role_check", "college_check", "writes", "audited", "verdict", "why", "services_called"])
    verdicts = collections.Counter()
    for e in sorted(data["entries"], key=lambda e: (e["kind"], e["file"], e["line"])):
        verdict, why = HAND.get((e["file"], e["name"])) or HAND.get((e["file"], "*")) or (
            ("ok", "session, role and college checked on the server") if e["signedIn"] and e["role"] and e["tenant"] else ("REVIEW", "not judged yet"))
        # A service that writes without looking at the role itself is safe only when it is limited to the caller's own rows or its caller checked.
        verdicts[verdict] += 1
        yes = lambda v: "yes" if v else "no"
        w.writerow([e["kind"], e["name"], e["file"], e["line"], yes(e["signedIn"]), yes(e["role"]), yes(e["tenant"]), yes(e["writes"]), yes(e["audit"]), verdict, why,
                    " ".join(sorted({c["name"] for c in e["calls"]})[:12])])
print(len(out), "rows", dict(sorted(counts.items())))
print("entry points", len(data["entries"]), dict(verdicts))
if verdicts["REVIEW"]: sys.exit("Some entry points have no verdict: judge them by hand in HAND.")
