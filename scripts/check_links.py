#!/usr/bin/env python3
"""Every in-app address written in app/ and lib/ (href, redirect, router.push, action links, notification targets) against the routes
that exist. Dynamic parts (${...}) match one path segment. Prints addresses with no page or route handler; exit 1 if any."""
import glob, re, sys

routes = set()
for path in glob.glob("app/**/page.tsx", recursive=True) + glob.glob("app/**/route.ts", recursive=True):
    routes.add("/" + re.sub(r"/?(page\.tsx|route\.ts)$", "", path[4:]))
patterns = [re.compile("^" + "/".join("[^/]+" if s.startswith("[") and "..." not in s else ".+" if s.startswith("[") else re.escape(s)
                                      for s in r.split("/")) + "/?$") for r in sorted(routes)]
public = {re.sub(r"\d+(?=\.png)|(?<=join-qr/)[\w-]+", "x", "/" + p[7:]) for p in glob.glob("public/**/*", recursive=True)} | {"/driver-assets/icon-"} | {"/" + p[7:] for p in glob.glob("public/**/*", recursive=True)} | {"/manifest.webmanifest", "/favicon.ico"}

found = {}
def note(raw, where):
    # A nested template such as ${a ? `x` : ""} is one unknown value; drop from the first query or hash.
    clean, depth, out = raw, 0, ""
    i = 0
    while i < len(clean):
        if clean.startswith("${", i): depth += 1; i += 2; out += "\0" if depth == 1 else ""; continue
        if depth:
            if clean[i] == "{": depth += 1
            if clean[i] == "}": depth -= 1
            i += 1; continue
        out += clean[i]; i += 1
    path = re.split(r"[?#]", out)[0]
    if "\0" in path and not re.search(r"/\0", path): path = path.split("\0")[0]   # "/notices${query}": the tail is a query
    path = re.sub(r"([^/])\0.*$", r"\1", path) if re.search(r"[^/]\0$", path) else path
    found.setdefault(path.replace("\0", "x"), []).append(where)

literal = r"(\"(/[^\"\n]*)\"|'(/[^'\n]*)'|`(/(?:[^`\\]|\\.)*)`)"
context = re.compile(r"(?:\bhref|\baction|\blink|\bpath|\burl|\bto|\bsrc|\btarget|\bpage)\s*[=:]\s*\{?\s*" + literal + r"|(?:redirect|push|replace|permanentRedirect|revalidatePath|here|at|fetch)\(\s*" + literal
                     + r"|\[\s*" + literal + r"\s*,\s*[\"'`]" + r"|\?\s*" + literal + r"\s*:|:\s*" + literal + r"\s*[,}\]);]")
for path in sorted(glob.glob("app/**/*.ts*", recursive=True) + glob.glob("lib/**/*.ts", recursive=True)):
    text = open(path, encoding="utf8").read()
    for m in context.finditer(re.sub(r"revalidatePath\([^)]*\)", lambda x: " " * len(x[0]), text)):
        raw = next((g for g in m.groups() if g and g.startswith("/")), None)
        if raw and not raw.startswith("//") and re.match(r"^/[a-z.\[$]?", raw):
            note(raw, f"{path}:{text.count(chr(10), 0, m.start()) + 1}")
linked = {route for route, pattern in zip(sorted(routes), patterns) if any(p != "/" and pattern.match(p) for p, w in found.items())} | {"/"}
missing = {p: w for p, w in found.items() if p not in public and not any(r.match(p) for r in patterns) and p != "/"}
if __name__ == "__main__":
    for p, w in sorted(missing.items()): print(p, w[0], f"(+{len(w) - 1})" if len(w) > 1 else "")
    print(f"{len(found)} addresses, {len(routes)} routes, {len(missing)} without a route", file=sys.stderr)
    pages = {"/" + re.sub(r"/?page\.tsx$", "", p[4:]) for p in glob.glob("app/**/page.tsx", recursive=True)}
    print("pages no link leads to:", ", ".join(sorted(pages - linked)) or "none", file=sys.stderr)
    sys.exit(1 if missing else 0)
