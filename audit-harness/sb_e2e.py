"""Second Brain ingestion E2E against the live backend (port 8010).

Controlled fixture vault — NOT the user's real vault. Verifies:
folder ingestion, nested folders, unsupported/empty files, docs+chunks,
embeddings via stats delta, keyword + semantic search, knowledge graph,
re-scan idempotency, change detection, duplicate dedupe, deletion status,
source integrity (originals untouched), and source cleanup.

Live scans run as async jobs — every scan is polled to completion and the
job's `summary` is used for assertions.
"""
import hashlib
import json
import os
import shutil
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://localhost:8010"
FIX = "/home/hemanth/cortex-audit-fixture/vault"
EVID = "/mnt/DataSSD/projects/cortex/productivity_app/audit-harness/evidence/sb-e2e-results.json"
RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append({"check": name, "ok": bool(ok), "detail": str(detail)[:400]})
    print(("PASS " if ok else "FAIL ") + name + (" | " + str(detail)[:220] if detail else ""))


def req(method, path, body=None, timeout=120):
    url = BASE + path
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method)
    if data:
        r.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            raw = resp.read().decode()
            return {"status": resp.status, "json": json.loads(raw) if raw else None}
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        return {"status": e.code, "json": (json.loads(raw) if raw else None), "error": raw[:300]}


def wait_job(job_id, timeout_s=120):
    for _ in range(timeout_s):
        jr = req("GET", f"/api/kb/jobs/{job_id}")
        j = jr["json"] or {}
        if j.get("status") in ("done", "failed"):
            return j
        time.sleep(1)
    return {"status": "timeout", "id": job_id}


def scan_and_wait(src_id, path=""):
    q = f"?path={urllib.parse.quote(path)}" if path else ""
    body = req("POST", f"/api/kb/sources/{src_id}/scan{q}", timeout=180)["json"] or {}
    job = body.get("job") or {}
    if body.get("summary") is not None and job.get("status") == "done":
        return body["summary"], job
    if job.get("id"):
        done = wait_job(job["id"])
        return done.get("summary") or {}, done
    return {}, job


def hash_tree(root):
    out = {}
    for dp, _, fns in os.walk(root):
        for fn in fns:
            p = os.path.join(dp, fn)
            out[os.path.relpath(p, root)] = hashlib.sha256(open(p, "rb").read()).hexdigest()
    return out


def docs_of(src_id):
    r = req("GET", f"/api/kb/documents?source_id={src_id}&page_size=100")
    return {d["path_rel"]: d for d in (r["json"]["items"] if r["json"] else [])}


def stats():
    return req("GET", "/api/kb/stats")["json"]


def search(q, mode=None):
    m = f"&mode={mode}" if mode else ""
    return req("GET", f"/api/kb/search?q={urllib.parse.quote(q)}{m}")


# ── Pre-cleanup: remove any leftover fixture source from an earlier run ────────
sources = (req("GET", "/api/kb/sources")["json"] or {}).get("items", [])
for s in sources:
    if s.get("name") == "AUDIT fixture vault" or (s.get("root_path") or "").startswith("/home/hemanth/cortex-audit-fixture"):
        req("DELETE", f"/api/kb/sources/{s['id']}")
        print(f"pre-cleanup: removed stale fixture source {s['id']}")

# ── 0. Fixture ────────────────────────────────────────────────────────────────
shutil.rmtree(FIX, ignore_errors=True)
os.makedirs(FIX + "/nested", exist_ok=True)
FILES = {
    "react-hooks.md": "---\ntitle: React Hooks\n---\n# React Hooks\nuseState and useEffect manage state and side effects in function components. [[state-management]]\n",
    "state-management.md": "---\ntitle: State Management\n---\n# State Management\nRedux and Zustand centralize application state across components. React context is a lighter alternative. [[react-hooks]]\n",
    "sql-joins.md": "# SQL Joins\nINNER JOIN, LEFT JOIN and RIGHT JOIN combine rows from two or more tables by a related column.\n",
    "nested/deep-notes.md": "# Deep Notes\nNested directory ingestion check - database normalization (1NF, 2NF, 3NF) and anomaly avoidance. Quixotic zephyr marker.\n",
    "skip.xyz": "not an extractable file type; must be ignored by the scanner\n",
    "empty.md": "",
}
for rel, content in FILES.items():
    with open(os.path.join(FIX, rel), "w") as fh:
        fh.write(content)
before_hashes = hash_tree(FIX)
check("fixture created (6 files)", len(before_hashes) == 6, sorted(before_hashes))

stats_before = stats()

# ── 1. Add source ─────────────────────────────────────────────────────────────
r = req("POST", "/api/kb/sources", {"name": "AUDIT fixture vault", "source_type": "vault_folder", "root_path": FIX})
src = r["json"]
check("source created", r["status"] == 201 and src and src.get("id"), r["status"])
src_id = src["id"]

# ── 2. First scan (async job, polled) ─────────────────────────────────────────
s1, job1 = scan_and_wait(src_id)
check("scan #1 completes (job done)", job1.get("status") == "done", job1.get("id"))
check("files_seen = 5 (skip.xyz ignored)", s1.get("files_seen") == 5, s1)
check("files added = 4 + 1 same-content duplicate deduped", s1.get("added") == 4 and (s1.get("duplicates_found") or 0) >= 1, s1)

docs = docs_of(src_id)
check("docs created for all extractable non-duplicate files", len(docs) == 4, sorted(docs))
md = docs.get("react-hooks.md", {})
check("react-hooks: status unchanged after ingest (parsed)", md.get("status") == "unchanged", md.get("status"))
check("react-hooks: chunks created", (md.get("chunk_count") or 0) >= 1, md.get("chunk_count"))
check("react-hooks: frontmatter parsed", (md.get("frontmatter") or {}).get("title") == "React Hooks", md.get("frontmatter"))
check("nested folder file ingested", "nested/deep-notes.md" in docs, sorted(docs))
check("empty file deduped against identical content (no separate doc)", "empty.md" not in docs and (s1.get("duplicates_found") or 0) >= 1, s1)

rc = req("GET", f"/api/kb/documents/{md.get('id')}/chunks")
check("chunks endpoint returns chunk rows", rc["status"] == 200 and len(rc["json"] or []) >= 1, len(rc["json"] or []))

# ── 3. Embeddings: per-doc reindex, verify persisted via stats delta ──────────
rr = req("POST", f"/api/kb/documents/{md.get('id')}/reindex")
job = (rr["json"] or {}).get("id")
if job:
    # Reindex includes vault-wide passes (near-dup over all edges) — allow up
    # to 6 minutes on a large vault.
    wait_job(job, timeout_s=360)
stats_after = stats()
delta = (stats_after.get("embedding_count") or 0) - (stats_before.get("embedding_count") or 0)
check("embeddings persisted (stats embedding_count increased)", delta >= 1, f"delta={delta}")

# ── 4. Search ─────────────────────────────────────────────────────────────────
kw = search("INNER JOIN tables", mode="keyword")
found_kw = any((h.get("document_id") == docs.get("sql-joins.md", {}).get("id")) for h in (kw["json"] or {}).get("items", []))
check("keyword search finds sql-joins.md content", found_kw, [h.get("title") for h in (kw["json"] or {}).get("items", [])][:5])

sem = search("combining rows from related tables")
found_sem = any((h.get("document_id") == docs.get("sql-joins.md", {}).get("id")) for h in (sem["json"] or {}).get("items", []))
check("semantic search retrieves sql-joins.md", found_sem, f"mode={(sem['json'] or {}).get('mode')} found={found_sem}")

# ── 5. Knowledge graph ────────────────────────────────────────────────────────
g = req("GET", f"/api/kb/graph?source={src_id}&limit=2000")
gj = g["json"] or {}
node_ids = {n.get("id") for n in gj.get("nodes", [])}
edge_pairs = {(e.get("source"), e.get("target")) for e in gj.get("edges", [])}
rh_id, sm_id = docs.get("react-hooks.md", {}).get("id"), docs.get("state-management.md", {}).get("id")
check("graph contains fixture doc nodes", {f"doc:{rh_id}", f"doc:{sm_id}"} <= node_ids,
      f"nodes={len(node_ids)} trunc={gj.get('truncated')}")
check("graph has wikilink edge between the two notes",
      (f"doc:{rh_id}", f"doc:{sm_id}") in edge_pairs or (f"doc:{sm_id}", f"doc:{rh_id}") in edge_pairs,
      f"edges={len(edge_pairs)} trunc={gj.get('truncated')}")
check("source-scoped graph is complete (not swamped by the concept catalog)", gj.get("truncated") is False,
      f"nodes={len(node_ids)} total_nodes={gj.get('total_nodes')}")

# ── 6. Re-scan idempotency ────────────────────────────────────────────────────
s2, _ = scan_and_wait(src_id)
check("re-scan: nothing added/changed", s2.get("added") == 0 and s2.get("changed") == 0, s2)
check("re-scan: files unchanged = 5", s2.get("unchanged") == 5, s2)
check("re-scan: no duplicate docs", len(docs_of(src_id)) == 4, len(docs_of(src_id)))

# ── 7. Content change → re-index reflects it ──────────────────────────────────
with open(os.path.join(FIX, "sql-joins.md"), "w") as fh:
    fh.write("# SQL Joins\nCROSS JOIN produces the cartesian product of two tables.\n")
s3, _ = scan_and_wait(src_id)
check("modified file detected as changed", s3.get("changed") == 1, s3)
rj = req("POST", f"/api/kb/documents/{docs.get('sql-joins.md', {}).get('id')}/reindex")
if (rj["json"] or {}).get("id"):
    wait_job(rj["json"]["id"])
kw2 = search("cartesian product", mode="keyword")
found2 = any((h.get("document_id") == docs.get("sql-joins.md", {}).get("id")) for h in (kw2["json"] or {}).get("items", []))
check("updated content is searchable after re-index", found2, [h.get("title") for h in (kw2["json"] or {}).get("items", [])][:5])

# ── 8. Duplicate file → dedupe, no extra canonical doc ────────────────────────
shutil.copyfile(os.path.join(FIX, "sql-joins.md"), os.path.join(FIX, "sql-joins-copy.md"))
s4, _ = scan_and_wait(src_id)
check("duplicate copy deduped (added=0, duplicates_found>=1)", s4.get("added") == 0 and (s4.get("duplicates_found") or 0) >= 1, s4)
check("still only 4 canonical docs (dedupe held)", len(docs_of(src_id)) == 4, len(docs_of(src_id)))

# ── 9. Deletion → status deleted, record retained ─────────────────────────────
os.remove(os.path.join(FIX, "nested/deep-notes.md"))
s5, _ = scan_and_wait(src_id)
check("removed file detected", s5.get("removed") == 1, s5)
d5 = docs_of(src_id).get("nested/deep-notes.md")
check("deleted file: record retained with status=deleted (no hard delete)", d5 is not None and d5.get("status") == "deleted", d5 and d5.get("status"))

# ── 10. Source integrity: originals untouched ─────────────────────────────────
after_hashes = hash_tree(FIX)
changed_files = {k for k in after_hashes if before_hashes.get(k) != after_hashes.get(k)}
# Exclude the two files the test itself edited/created deliberately.
unexpected = changed_files - {"sql-joins.md", "sql-joins-copy.md"}
check("originals not modified by ingestion (only our deliberate edits changed)", not unexpected, unexpected)

# ── 11. Cleanup: delete the fixture source + folder ───────────────────────────
rd = req("DELETE", f"/api/kb/sources/{src_id}")
check("fixture source deleted via API", rd["status"] in (200, 204), rd["status"])
time.sleep(1)
left = docs_of(src_id)
check("source deletion removed/cleaned its documents", len(left) == 0, f"left={len(left)}")
shutil.rmtree(FIX, ignore_errors=True)
check("fixture folder removed from disk", not os.path.exists(FIX))

# ── report ────────────────────────────────────────────────────────────────────
os.makedirs(os.path.dirname(EVID), exist_ok=True)
with open(EVID, "w") as fh:
    json.dump(RESULTS, fh, indent=2)
fails = [r for r in RESULTS if not r["ok"]]
print(f"\n=== SECOND BRAIN E2E: {len(RESULTS) - len(fails)}/{len(RESULTS)} passed, {len(fails)} failed ===")
for f in fails:
    print("FAILED:", f["check"], "|", f["detail"][:160])
