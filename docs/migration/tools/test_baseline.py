import json
import pathlib
import subprocess
import tempfile
import unittest
from baseline import build, identity, scan, serialized


class LegacyInventoryTests(unittest.TestCase):
    def test_exact_git_suffix_and_case(self):
        self.assertEqual(identity("https://github.com/Owner/digit"), "owner/digit")
        self.assertEqual(identity("https://github.com/Owner/git.git"), "owner/git")
        self.assertEqual(identity("https://github.com/Owner/widget/tree/main?q=x#y"), "owner/widget")

    def test_external_host_rejected(self):
        for url in ["https://github.com.evil.test/a/b", "https://github.com@evil.test/a/b", "file://github.com/a/b"]:
            with self.assertRaises(ValueError):
                identity(url)
        self.assertIsNone(identity("https://github.com/topics/python"))

    def test_duplicates_provenance_and_supporting_links(self):
        content = "## Rust\n- [a/b](https://github.com/a/b) - Uses https://github.com/c/d\n## Tools\n- [a/b](https://github.com/A/B)\n"
        found, headings, _ = scan("topics.md", content)
        self.assertEqual([x["role"] for x in found], ["catalog_entry", "supporting_link", "catalog_entry"])
        self.assertEqual([x["line"] for x in found], [2, 2, 4])
        self.assertEqual([x["section"] for x in found], ["Rust", "Rust", "Tools"])
        self.assertEqual(len({x["name"] for x in found}), 2)
        self.assertEqual(len(headings), 2)

    def test_empty_categories_not_silent_catalog_success(self):
        found, headings, fragments = scan("REPO_CATEGORIES.md", "# Repository Categories\n\n")
        self.assertEqual(found, [])
        self.assertEqual(len(headings), 1)
        self.assertEqual(fragments, [])

    def test_preserves_fragments_and_plain_entries(self):
        found, _, fragments = scan("README.md", "- [C#](#c#)\n- https://github.com/a/digit.git\n")
        self.assertEqual(fragments[0]["target"], "#c#")
        self.assertEqual(found[0]["name"], "a/digit")
        self.assertEqual(found[0]["role"], "catalog_entry")

    def test_bare_link_with_comma_delimiter(self):
        found, _, _ = scan("README.md", "See https://github.com/a/widget, alongside other tools.\n")
        self.assertEqual(found[0]["name"], "a/widget")


class PinnedTreeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.repo = pathlib.Path(self.temp.name)
        self.git("init", "-q")
        for name in ("README.md", "topics.md"):
            (self.repo / name).write_text("## Test\n- [a/b](https://github.com/a/b)\n")
        (self.repo / "REPO_CATEGORIES.md").write_text("# Repository Categories\n")
        self.git("add", ".")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "fixture")
        self.commit = self.git("rev-parse", "HEAD").strip()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.repo), *args], text=True)

    def test_inventory_uses_pinned_blobs_not_worktree(self):
        original = serialized(build(self.repo, self.commit))
        (self.repo / "README.md").write_text("corrupted working tree")
        self.assertEqual(original, serialized(build(self.repo, self.commit)))
        data = json.loads(original["manifest.json"])
        self.assertEqual(data["unique_catalog_entries"], 1)
        self.assertEqual(data["catalog_files"]["README.md"]["catalog_entry_occurrences"], 1)

    def test_missing_legacy_file_fails_closed(self):
        self.git("rm", "topics.md")
        self.git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "missing legacy file")
        with self.assertRaisesRegex(ValueError, "Missing legacy catalog path"):
            build(self.repo, self.git("rev-parse", "HEAD").strip())

    def test_mutable_ref_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "immutable"):
            build(self.repo, "HEAD")


if __name__ == "__main__":
    unittest.main()
