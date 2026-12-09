"""Prints JSON [{name, version, license, url, files: [{name, text}]}] for the distributions named
on stdin (one per line), from their installed metadata. Run by gen-notices.mjs inside the API's
uv environment. License files are the dist-info entries whose name looks like a license/notice."""

import json
import re
import sys
from importlib import metadata

LICENSE_FILE = re.compile(r"(^|/)(licen[sc]e|copying|notice|authors)[^/]*$", re.I)


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


wanted = {norm(n.strip()) for n in sys.stdin if n.strip()}
out = []
for dist in metadata.distributions():
    name = dist.metadata["Name"]
    if not name or norm(name) not in wanted:
        continue
    meta = dist.metadata
    lic = meta.get("License-Expression") or meta.get("License") or ""
    if not lic or len(lic) > 80 or "\n" in lic:
        classifiers = [c.split("::")[-1].strip() for c in meta.get_all("Classifier") or [] if c.startswith("License ::")]
        lic = "; ".join(classifiers) or (lic.splitlines()[0][:80] if lic else "UNKNOWN")
    files = []
    for f in dist.files or []:
        if LICENSE_FILE.search(str(f)):
            try:
                files.append({"name": str(f), "text": f.read_binary().decode("utf-8", errors="replace")})
            except OSError:
                pass
    url = meta.get("Home-page") or next(
        (u.split(",", 1)[1].strip() for u in meta.get_all("Project-URL") or [] if "," in u), ""
    )
    out.append({"name": name, "version": dist.version, "license": lic, "url": url, "files": files})
missing = wanted - {norm(d["name"]) for d in out}
if missing:
    # Platform-only requirements (pywin32 ...) are not part of the macOS build.
    print(f"py-licenses: not installed here, skipped: {sorted(missing)}", file=sys.stderr)
json.dump(sorted(out, key=lambda d: d["name"].lower()), sys.stdout)
