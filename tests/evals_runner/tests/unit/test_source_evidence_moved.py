import unittest

from domain.source_evidence import source_observation


class SourceEvidenceTest(unittest.TestCase):
    def test_listing_shared_text_and_distinct_records_are_not_interchangeable(self):
        # Given two records that share a sentence.
        records = {"fi.txt": ["Same.", "Original."], "sv.txt": ["Same.", "Translation."]}
        # When only names or common text are returned, then neither is a proven read.
        listing = source_observation("ls sources", "fi.txt\nsv.txt", records)
        self.assertEqual(["fi.txt", "sv.txt"], listing["source_listing"])
        self.assertNotIn("sources", listing)
        self.assertIsNone(source_observation("cat sources/fi.txt", "Same.", records))
        self.assertIsNone(source_observation("echo Original.", "Original.", records))
        self.assertIsNone(source_observation("printf '%s' Original.", "Original.", records))
        self.assertIsNone(source_observation("cat answer.txt", "Original.", records))
        self.assertIsNone(source_observation("cat sources/sv.txt", "Original.", records))
        # When both unique passages are returned, then each source is identified.
        reads = source_observation("cat sources/*", "Original.\nTranslation.", records)
        self.assertEqual(["fi.txt", "sv.txt"], reads["sources"])
