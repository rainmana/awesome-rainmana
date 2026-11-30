#!/usr/bin/env python3
"""Inventory a pinned legacy tree; no network, imports of legacy code, or Git writes."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

CATALOG_FILES = ("README.md", "topics.md", "REPO_CATEGORIES.md")
URL = re.compile(r"https?://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9_.-]+(?:[/?#][^\s<>\)\]\"']*)?", re.I)
ENTRY = re.compile(r"^\s*[-*] (?:\[[^\]]+\]\((https?://github\.com/[^)]+)\)|(https?://github\.com/\S+))", re.I)
RESERVED = {"features", "topics", "collections", "settings", "marketplace", "orgs", "users", "search", "sponsors"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def identity(url):
    parsed = urlsplit(url)
    if parsed.scheme not in {"https", "http"} or parsed.netloc.lower() != "github.com":
        raise ValueError("Not an exact GitHub URL")
    parts = parsed.path.strip("/").split("/")
    if len(parts) < 2 or parts[0].lower() in RESERVED:
        return None
    owner, name = parts[:2]
    if name.endswith(".git"):
        name = name[:-4]
    if not re.fullmatch(r"[A-Za-z0-9-]+", owner) or not re.fullmatch(r"[A-Za-z0-9_.-]+", name):
        raise ValueError("Invalid repository name")
    return f"{owner}/{name}".lower()


def scan(path, body):
    occurrences, headings, fragments = [], [], []
    section = None
    for number, line in enumerate(body.splitlines(), 1):
        heading = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
        if heading:
            section = heading.group(2)
            headings.append({"path": path, "line": number, "level": len(heading.group(1)), "text": section})
        entry = ENTRY.match(line)
        entry_start = next((entry.start(i) for i in (1, 2) if entry.group(i)), None) if entry else None
        for match in URL.finditer(line):
            name = identity(match.group())
            if name:
                occurrences.append({"path": path, "line": number, "column": match.start() + 1,
                    "url": match.group(), "name": name, "section": section,
                    "role": "catalog_entry" if match.start() == entry_start else "supporting_link",
                    "line_sha256": digest(line.encode())})
        for match in re.finditer(r"\]\((#[^)]*)\)", line):
            fragments.append({"path": path, "line": number, "target": match.group(1)})
    return occurrences, headings, fragments


def build(repo, commit):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("Use an immutable full 40-character commit SHA")
    if git(repo, "rev-parse", f"{commit}^{{commit}}").decode().strip() != commit:
        raise ValueError("Commit mismatch")
    files, occurrences, headings, fragments, stats = [], [], [], [], {}
    for row in git(repo, "ls-tree", "-rz", "--full-tree", commit).split(b"\0"):
        if not row:
            continue
        metadata, raw_path = row.split(b"\t", 1)
        mode, kind, oid = metadata.decode().split()
        path = raw_path.decode()
        if kind != "blob":
            raise ValueError(f"Unsupported tree entry: {path}")
        data = git(repo, "cat-file", "blob", oid)
        files.append({"path": path, "mode": mode, "git_blob": oid, "bytes": len(data), "sha256": digest(data)})
        if path in CATALOG_FILES:
            found, hs, fs = scan(path, data.decode("utf-8"))
            occurrences.extend(found)
            headings.extend(hs)
            fragments.extend(fs)
            entries = [x for x in found if x["role"] == "catalog_entry"]
            stats[path] = {"unique_repository_links": len({x["name"] for x in found}),
                "repository_link_occurrences": len(found), "catalog_entry_occurrences": len(entries),
                "unique_catalog_entries": len({x["name"] for x in entries}),
                "headings": len(hs), "fragment_links": len(fs)}
    if set(stats) != set(CATALOG_FILES):
        raise ValueError("Missing legacy catalog path")
    records = []
    for name in sorted({x["name"] for x in occurrences}):
        refs = [i for i, x in enumerate(occurrences) if x["name"] == name]
        records.append({"legacy_id": "legacy:" + digest(name.encode()), "name": name,
            "github_id": None, "identity_status": "unresolved_at_git_baseline",
            "is_catalog_entry": any(occurrences[i]["role"] == "catalog_entry" for i in refs),
            "occurrence_indexes": refs})
    return {
        "manifest.json": {"schema_version": 1, "repository": "rainmana/awesome-rainmana",
            "source_commit": commit, "source_tree": git(repo, "rev-parse", f"{commit}^{{tree}}").decode().strip(),
            "reachable_commits": int(git(repo, "rev-list", "--count", commit)), "files": files,
            "catalog_files": stats, "unique_repository_links": len(records),
            "unique_catalog_entries": sum(r["is_catalog_entry"] for r in records),
            "anchor_policy": "Raw heading text and exact legacy fragment targets; rendered anchors must be verified before rewriting."},
        "repositories.jsonl": records, "occurrences.jsonl": occurrences,
        "anchors.json": {"headings": headings, "fragment_links": fragments},
    }


def serialized(artifacts):
    return {name: (("\n".join(json.dumps(row, sort_keys=True, ensure_ascii=False) for row in data) + "\n")
        if name.endswith(".jsonl") else json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode()
        for name, data in artifacts.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--commit", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--verify", action="store_true")
    args = parser.parse_args()
    artifacts = serialized(build(args.repo, args.commit))
    if args.verify:
        for name, data in artifacts.items():
            if (args.output / name).read_bytes() != data:
                raise SystemExit(f"FAIL: {name} differs from pinned Git tree")
        print("PASS: all four baseline artifacts reproduce byte-for-byte from pinned Git blobs")
    else:
        args.output.mkdir(parents=True, exist_ok=False)
        for name, data in artifacts.items():
            (args.output / name).write_bytes(data)
        print(json.dumps(build_summary(args.output)))


def build_summary(output):
    manifest = json.loads((output / "manifest.json").read_text())
    return {key: manifest[key] for key in ("source_commit", "reachable_commits", "catalog_files", "unique_repository_links", "unique_catalog_entries")}


if __name__ == "__main__":
    main()
