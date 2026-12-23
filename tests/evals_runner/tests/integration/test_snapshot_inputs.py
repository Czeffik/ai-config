"""Check evidence used to compare the two recommendation conditions."""

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from infrastructure.snapshots import paired_config_sha256


class ComparisonSettings(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "models.json"
        self.config = {"defaults": {"selection": "recommended", "worker": "inherit"},
                       "providers": {"one": {"standard": "worker"}},
                       "skills": {"research-topic": {"recommendations": {"one": {"language_researcher": "standard"},
                                                                         "two": {"source_reviewer": "standard"}}}}}

    def save_and_hash(self, settings, condition):
        data = json.dumps(settings).encode()
        self.path.write_bytes(data)
        return paired_config_sha256(self.path, hashlib.sha256(data).hexdigest(), "one", condition)

    def test_only_the_active_providers_skill_recommendation_is_omitted(self):
        present = self.save_and_hash(self.config, "present")
        self.assertIsNotNone(present)
        absent = deepcopy(self.config)
        del absent["skills"]["research-topic"]["recommendations"]["one"]
        self.assertEqual(present, self.save_and_hash(absent, "absent"))
        for section, replacement in (("defaults", {"selection": "recommended", "worker": "standard"}),
                                     ("providers", {"one": {"standard": "another-model"}}),
                                     ("skills", {"research-topic": {"recommendations": {"two": {"scope": "new"}}}})):
            with self.subTest(section=section):
                modified = dict(absent)
                modified[section] = replacement
                self.assertNotEqual(present, self.save_and_hash(modified, "absent"))

    def test_missing_invalid_or_modified_files_cannot_establish_comparability(self):
        self.assertIsNone(paired_config_sha256(self.path, "missing", "one", "present"))
        self.assertIsNone(self.save_and_hash({}, "present"))
        self.assertIsNone(self.save_and_hash(self.config, "absent"))
        self.assertIsNone(paired_config_sha256(self.path, "old hash", "one", "present"))
        self.path.write_bytes(b"{")
        self.assertIsNone(paired_config_sha256(self.path, hashlib.sha256(b"{").hexdigest(), "one", "present"))
