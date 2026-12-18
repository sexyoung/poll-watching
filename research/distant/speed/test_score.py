import unittest
from score import score, quantiles


class Timing(unittest.TestCase):
    def test_preview_needs_the_right_final_number_after_last_conflict(self):
        event = dict(start=1, end=1.5, candidate=3, closed=1.9)
        run = dict(events=[event], rows=[
            dict(lift=1, time=t, preview=n, elapsed=10)
            for t, n in [(1.1,3), (1.2,4), (1.3,3), (1.4,None)]
        ])
        refs = [dict(start=1.1, end=1.3, number=3)]
        row, = score(refs, run)
        self.assertEqual(row['preview'],310)
        self.assertTrue(row['wrongPreview'])
        self.assertFalse(row['timely'])
        self.assertEqual(row['close'],400)
        event['candidate'] = None
        row, = score(refs, run)
        self.assertIsNone(row['preview'])
        self.assertEqual(row['status'],'未判')

    def test_missing_detection_does_not_borrow_another_preview(self):
        refs = [dict(start=1.1, end=1.3, number=3)]
        row, = score(refs, dict(events=[],rows=[dict(lift=2, time=2.1, preview=3)]))
        self.assertEqual(row['status'],'漏偵')
        self.assertFalse(row['timely'])
        self.assertIsNone(row['close'])

    def test_quantiles(self):
        self.assertEqual(quantiles([1,2,3,4]),[2.5,4,4])
        self.assertEqual(quantiles(range(1,101)),[50.5,95,99])
