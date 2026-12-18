import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from tracking import counts, pair, stage
from report import align, classify, compare_readers, reviewed_lifts, transfer_counts


def event(start,end,n):
    return dict(start=start,end=end,candidate=n)


def ref(t,n):
    return dict(second=t,a=t-.3,b=t+.3,label=n)


class Report(unittest.TestCase):
    def test_incorrect_invalid_is_a_mistake_not_an_abstention(self):
        windows = [dict(ref=dict(label=3)), dict(ref=dict(label=5)), {}]
        results = [dict(candidate=None, invalid='blank'), dict(candidate=None),
                   dict(candidate=None, invalid='between')]
        tally = counts(windows, results)
        self.assertEqual((tally['known'], tally['判錯'], tally['未判號']), (2, 1, 1))


    def test_review_keeps_missing_and_abstention_distinct(self):
        detected = dict(event(1,2,None),shot='1',second=1.1,
                        comparison=dict(native=dict(candidate=None),half=dict(candidate=5)))
        review = [dict(event='1',start=1,end=2,second=1.25,label='5',x='',note=''),
                  dict(event='M01',start=3,end=4,second=3.2,label='3',x='',note='')]
        rows = reviewed_lifts([detected], review)
        for e in rows:
            classify(e,False)
            e.update({'from':e['start'],'to':e['end']})
        item = dict(events=rows,id='test',reviewFile='review.csv')
        with TemporaryDirectory() as folder:
            compare_readers(item,Path(folder)/'index.html')
        self.assertEqual([e['status'] for e in rows],['未判號','漏偵'])
        self.assertEqual(item['comparisonStats']['standard'],{'未判號':1})
        self.assertEqual(item['comparisonStats']['fallback'],{'判對':1})
        self.assertIsNone(detected['candidate'])
        self.assertEqual(detected['scanSecond'],1.1)
        self.assertEqual(rows[1]['ref']['label'],3)

    def test_changed_window_invalidates_visual_review(self):
        e = dict(event(1,2,5),shot='1',second=1.2)
        r = dict(event='1',start=1,end=2.1,second=1.2,label='5',x='',note='')
        with self.assertRaises(ValueError):
            reviewed_lifts([e],[r])

    def test_transfer_separates_visible_misses_from_abstentions(self):
        rows = [
            dict(candidate=3, base=None, alone=3, ref=dict(label=3)),
            dict(candidate=6, base=None, alone=6, ref=dict(label=5)),
            dict(candidate=5, base=None, alone=5),
            dict(candidate=None, ref=dict(label=2), missing='漏偵', visible=2),
            dict(candidate=1, base=1, alone=3, ref=dict(label=1)),
        ]
        trial = transfer_counts(rows)
        self.assertEqual(trial['extra'], {'判對':1, '判錯':1, '未核對':1})
        self.assertEqual(trial['counts']['base']['未判號'],2)
        self.assertEqual(trial['counts']['candidate'], {'判對':2,'判錯':1,'未核對':1,'漏偵':1})
        self.assertEqual(trial['missed'],{'short':1})
        with self.assertRaises(ValueError):
            transfer_counts([dict(candidate=6,base=5)])

    def test_tracking_never_credits_split_merge_or_extra_events(self):
        windows = [dict(event(a, a+1, None), ref={'label': 3}) for a in (1, 3, 5, 7, 9)]
        matches, extra = pair(windows, [event(1, 1.3, 3), event(1.6, 2, 3), event(3, 6, 3),
                                        event(7, 8, None), event(12, 13, 3)])
        self.assertEqual(extra, [event(12, 13, 3)])
        self.assertEqual(counts(windows, matches), {'total':5, 'known':5, 'matched':1,
                                                   '配對不明':3, '未判號':1, '漏偵':1})

    def test_tracking_counts_include_all_windows_but_only_score_readable_numbers(self):
        windows = [dict(event(1, 2, None), ref={'label': 3}), event(4, 5, None)]
        matches, extra = pair(windows, [event(.9, 2.1, 3), event(4.2, 5.2, 4)])
        self.assertFalse(extra)
        self.assertEqual(counts(windows, matches), {'total':2, 'known':1, 'matched':2, '判對':1})
        self.assertEqual([stage(x) for x in (999, 1000, 1300)], ['訓練段', '選模段', '保留段'])

    def test_match(self):
        valid,wrong,unknown,absent = align(
            [event(1,2,1),event(3,4,2),event(5,6,3)], [ref(1.5,1),ref(3.5,3),ref(8,2)])
        self.assertEqual([classify(e,False)['status'] for e in (valid,wrong,unknown,absent)],
                         ['判對','判錯','未核對','漏偵'])

    def test_split_merge(self):
        rows=align([event(1,2,1),event(2.1,3,1),event(4,8,1)],
                   [ref(2,1),ref(5,1),ref(7,1)])
        self.assertEqual(sum(r.get('missing')=='配對不明' for r in rows),3)
        self.assertFalse(any(classify(e,False)['status']=='判對' for e in rows))

    def test_reference_never_supplies_a_prediction(self):
        e = align([event(1,2,None)], [ref(1.5,5)])[0]
        self.assertEqual(classify(e,False)['status'],'未判號')
        self.assertIsNone(e['candidate'])
        self.assertEqual(e['ref']['label'],5)
        predicted = classify(event(3,4,5),False)
        self.assertEqual(predicted['status'],'未核對')
        self.assertEqual(predicted['candidate'],5)

    def test_advisory_is_separate(self):
        e=event(1,2,None)
        self.assertEqual(classify(e,False)['validity'],'未確定')
        e.update(review=dict(reason='unmarked',support=10,frames=15),issue='未見圈印')
        self.assertEqual(classify(e,False)['validity'],'疑似無效')
        e.update(ref=ref(1.5,'invalid'))
        self.assertEqual(classify(e,False)['validity'],'無效票')
        self.assertIn('未見圈印',e['note'])
        self.assertEqual(classify(e,True)['status'],'對照')


if __name__=='__main__':
    unittest.main()
