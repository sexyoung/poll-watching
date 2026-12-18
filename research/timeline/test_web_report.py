"""Check tally extraction and scoring with synthetic HUD changes only."""
import unittest
from unittest.mock import patch
from web_events import presentations, quantile, source_range
from web_sources import STATIONS, VIDEOS
from web_report import TRAIN, attach_reviews, clip_url, compare_replay, entry, match, describe, playback, prepare_playback, references, stats, station_annotations, export_review_crops

wait='等待亮票，定位後會出現灰框'
def sample(t,status,counts=(0,0),pending=0,invalid=0):
    totals=[f'{n+1} 號 {x} 票' for n,x in enumerate(counts)]
    if pending: totals.append(f'待確認 {pending} 張')
    if invalid: totals.append(f'初判無效 {invalid} 張')
    return dict(sourceSeconds=t,status=status,totals=totals)
def read(*changes):
    return presentations(dict(duration=10,changes=changes))
class CheckReport(unittest.TestCase):
    def test_default_replays_only_schedule_separate_stations(self):
        self.assertNotIn('n04', STATIONS)
        self.assertNotIn('n25', STATIONS)
        self.assertTrue({'n04l','n04r','n25l','n25r','n07','n07y'} <= set(STATIONS))

    def test_shuang_replaces_mixed_run_and_keeps_old_labels_on_yellow_only(self):
        left,right=entry('n25l'),entry('n25r')
        self.assertNotIn('n25',VIDEOS)
        self.assertEqual({k for k,v in VIDEOS.items() if v['file']==left['file']},{'n25l','n25r'})
        self.assertEqual((left['count'],right['count']),(18,6))
        self.assertEqual(left['duration'],right['duration'])
        self.assertTrue(left['trained'] and right['trained'])
        self.assertEqual(left['crop'][0],0)
        self.assertLessEqual(left['crop'][0]+left['crop'][2],right['crop'][0])
        self.assertTrue(all(m['crop'][1]+m['crop'][3]<700 for m in (left,right)))
        refs=references()
        self.assertNotIn('n25',refs)
        self.assertEqual([r['label'] for r in refs['n25r']],[5,3,3,5,3,3,5,3,5,5,5])
        self.assertEqual(len(refs['n25l']),31)
        self.assertFalse({r['second'] for r in refs['n25l']} & {r['second'] for r in refs['n25r']})
        for m in (left,right):
            self.assertEqual(playback(m,dict(codec_name='hevc')), {})
        reviews=list(station_annotations('web-reviews.csv'))
        self.assertFalse(any(r['id']=='n25' for r in reviews))
        self.assertTrue(any(r['id']=='n25r' and float(r['second'])==1256 for r in reviews))

    def test_missed_lifts_are_not_votes_or_invalid_papers(self):
        events=[]
        match(events,references()['n25l'])
        for e in events: describe(e,False)
        score=stats(events)
        self.assertEqual(score['漏偵'],31)
        self.assertEqual(score['refs'],23)
        self.assertFalse(any(score.get(k) for k in ('detected','number','invalid','判對')))

    def test_reject_review_crops_outside_the_station(self):
        item=entry('n25l')
        item['crop']=[512,158,512,480]
        with self.assertRaisesRegex(ValueError,'outside n25l'):
            export_review_crops(item,[dict(ref=references()['n25l'][0])],None)

    def test_visual_crop_cannot_supply_a_candidate_or_an_extra_reference(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        crop=dict(id='n25r',second='5.5',x=1000,y=280,w=200,h=120)
        e=dict(start=5,end=6,candidate=None)
        with TemporaryDirectory() as folder, patch('web_report.read_csv',return_value=[crop]), \
                patch('web_report.subprocess.run',side_effect=lambda cmd,**kw: Path(cmd[-1]).touch()) as run:
            export_review_crops(entry('n25r'),[e,e.copy()],Path(folder))
            run.assert_not_called()
            export_review_crops(entry('n25r'),[e],Path(folder))
            self.assertEqual(e['imageSecond'],5.5)
            self.assertTrue((Path(folder)/e['referenceImage']).is_file())
            self.assertNotIn('ref',e)
            self.assertIsNone(e['candidate'])

    @patch('pathlib.Path.is_file',return_value=True)
    def test_original_clip_does_not_use_screen_clock(self, _):
        m=dict(file='videos/new/一 區#1.mp4',id='test',actual=60)
        m['playback']=playback(m,dict(codec_name='h264'))
        self.assertEqual(m['playback']['original'],'videos/new/%E4%B8%80%20%E5%8D%80%231.mp4')
        e=dict(start=4.25,end=5,second=4.5,settled=5.75,to=9)
        e['from']=6
        m['events']=[e]
        prepare_playback(None,m)
        self.assertEqual(clip_url(m,e),m['playback']['original']+'#t=3.45,6.4')
        for extra in (dict(crop=[0,0,80,60]),dict(warning=True),dict(partial=True)):
            m['playback']=playback(m|extra,dict(codec_name='h264'))
            self.assertNotIn('codec',m['playback'])
            self.assertTrue(clip_url(m,e).endswith('/test/preview.mp4#t=6,9'))
        self.assertNotIn('codec',playback(m,dict(codec_name='prores')))
        self.assertNotIn('codec',playback(m|dict(file='videos/../other.mp4'),dict(codec_name='h264')))

    def test_source_clip_bounds(self):
        def clip(start,end,shot):
            return source_range(dict(start=start,end=end,second=shot),60)
        self.assertEqual(clip(0,0,0),[0,.65])
        self.assertEqual(clip(59.95,59.95,59.95),[59,60])
        self.assertEqual(clip(10,24,16),[14,18.65])
        self.assertEqual(playback(dict(file='videos/missing.zip/test.mov'),dict(codec_name='h264')), {})

    def test_separate_stations_do_not_share_candidate_labels(self):
        left,right=entry('n04l'),entry('n04r')
        self.assertEqual(left['file'],right['file'])
        self.assertEqual((left['count'],right['count']),(18,6))
        self.assertTrue({'n04','n04l','n04r'} <= TRAIN)
        x,y,w,h=left['crop']
        self.assertLessEqual(x+w,right['crop'][0])
        self.assertTrue(all(m['crop'][1]+m['crop'][3]<700 for m in (left,right)))
        refs=references()
        # The right station copies the six raised-ballot labels from n04 and adds
        # its own visually checked ones. None come from the left station.
        own=[r for r in refs['n04r'] if r['label'] and r not in refs['n04']]
        self.assertTrue(all(r in refs['n04r'] for r in refs['n04']))
        self.assertEqual([(r['second'],r['label']) for r in own],[(3.75,5),(7.65,3),(11.95,3),(28.0,5)])
        self.assertEqual([(r['second'],r['label']) for r in refs['n04l'] if r['label']],
                         [(4.70,17),(10.50,9),(27.66,2),(33.43,15)])
        self.assertEqual(sum(not r['label'] for r in refs['n04l']),3)

    def test_vote_only_on_increment(self):
        ev=read(sample(0,'正在準備辨識'),sample(2,'確認圈印中'),sample(2.1,'暫判 1 號，放下後計票'),
                sample(2.5,'暫判 2 號，放下後計票'),sample(3,wait),sample(3.55,wait,(0,1)),
                sample(4,'暫判 2 號，放下後計票',(0,1)),sample(5,wait,(0,1)),sample(5.5,wait,(0,2)))
        self.assertEqual([e['candidate'] for e in ev],[2,2])
        self.assertEqual([e['delay'] for e in ev],[100,0])
        self.assertEqual(ev[0]['matchDelay'],500)
        self.assertEqual(ev[0]['provisional'],[1,2])
        self.assertEqual(ev[0]['second'],2.75)

    def test_end_without_drop_and_pending_are_distinct(self):
        ev=read(sample(1,'暫判 2 號'),sample(2,wait),sample(2.45,wait,pending=1),
                sample(5,'暫判 1 號',pending=1))
        for e in ev: describe(e,False)
        self.assertEqual([e['status'] for e in ev],['未判號','未結算'])
        self.assertEqual(stats(ev)['detected'],1)
        self.assertEqual(stats(ev)['number'],0)

    def test_end_tally_uses_only_a_completed_playback_increment(self):
        changes=[sample(0,wait),sample(9,'暫判 1 號'),sample(9.8,wait)]
        end=dict(ended=True,seconds=10,totals=sample(10,wait,(0,1))['totals'])
        def run(**overrides):
            return presentations(dict(duration=10,changes=changes,samples=[{**end,**overrides}]))
        event,=run()
        self.assertEqual(event['candidate'],2)
        self.assertEqual(event['provisional'],[1])
        self.assertTrue(event['endTally'])
        self.assertEqual(event['settled'],10)
        for kwargs in (dict(ended=False),dict(error='aborted'),dict(seconds=8),dict(totals=changes[-1]['totals'])):
            self.assertIsNone(run(**kwargs)[0]['settled'])
        pending,=run(totals=sample(10,wait,pending=1)['totals'])
        describe(pending,False)
        self.assertEqual(pending['status'],'未判號')
        with self.assertRaises(ValueError): run(totals=sample(10,wait,(1,1))['totals'])

    def test_end_tally_does_not_duplicate_a_visible_increment(self):
        changes=[sample(9,'暫判 1 號'),sample(9.9,wait,(1,0))]
        end=dict(ended=True,seconds=10,totals=changes[-1]['totals'])
        event,=presentations(dict(duration=10,changes=changes,samples=[end]))
        self.assertEqual(event['settled'],9.9)
        self.assertNotIn('endTally',event)

    def test_invalid_needs_an_increment(self):
        ev=read(sample(1,'初判無效票 · 全票未見圈印'),sample(2,wait),sample(2.3,wait,invalid=1))
        describe(ev[0],False)
        self.assertEqual(ev[0]['status'],'初判無效')
        self.assertIn('全票未見圈印',ev[0]['note'])
        self.assertEqual(stats(ev)['invalid'],1)

    def test_replay_uses_time_and_preserves_splits_and_merges(self):
        def event(a,b,status='未判號',**extra):
            return dict(start=a,end=b,status=status,**extra)
        old=[event(1,4,provisional=[2,3]),event(5,6),event(7,8,'判對'),
             event(9,10),event(11,12,'未結算'),event(13,14)]
        now=[event(1,2),event(1.5,1.5,missing='配對不明'),event(2,4,'判對'),
             event(5,8),event(9.6,10.6),event(11.5,12.5,'判對'),event(13,14,overlap=2)]
        rows=compare_replay(old,now)
        self.assertEqual([r['result'] for r in rows],['原時段拆成多段','多段合併','時段未對應','判對','多筆參考重疊'])
        self.assertEqual(rows[0]['hits'],[0,2])
        self.assertEqual(rows[0]['previews'],[2,3])
        self.assertEqual(rows[3]['index'],4)
        self.assertEqual(rows[3]['hits'],[5])

    def test_codex_notes_do_not_vote(self):
        ev=read(sample(1,'確認圈印中'),sample(2,wait,pending=1))
        for e in ev: describe(e,False)
        before=stats(ev)
        movies=[dict(id='x',events=ev,actual=10)]
        notes=[dict(id='x',second=t,reading='3 號',evidence='第 3 欄上方有印') for t in [1.5,4]]
        for _ in range(2): attach_reviews(movies,notes)
        self.assertIsNone(ev[0]['candidate'])
        self.assertEqual(stats(ev),before)
        self.assertEqual(len(ev[0]['reviews']),1)
        self.assertEqual(movies[0]['reviews'][0]['index'],0)
        self.assertNotIn('index',movies[0]['reviews'][1])

    def test_many_to_one_is_not_scored(self):
        ev=read(sample(1,'暫判 1 號'),sample(5,wait),sample(5.5,wait,(1,0)))
        match(ev,[dict(second=t,a=t-.3,b=t+.3,label=1) for t in (2,3,8)])
        for e in ev: describe(e,False)
        s=stats(ev)
        self.assertEqual([s[k]for k in ('refs','配對不明','漏偵','detected')],[3,2,1,1])
        self.assertNotIn('判對',s)
        self.assertEqual(quantile([100,200],.5),150)

if __name__=='__main__': unittest.main()
