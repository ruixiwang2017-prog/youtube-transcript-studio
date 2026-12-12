import unittest
from unittest.mock import patch
from backend import main


class CaptionTests(unittest.TestCase):
    def test_cues_with_and_without_ids(self):
        raw = "WEBVTT\n\n00:00:00.000 --> 00:00:02.500 align:start\n第一行\n\n2\n00:02.500 --> 00:04.000\n<i>A</i> &amp;\nB"
        items = main.parse_vtt(raw.replace('\n', '\r\n'))
        self.assertEqual([i['text'] for i in items], ['第一行', 'A & B'])
        self.assertEqual(items[-1]['duration'], 1.5)

    def test_no_empty_results(self):
        with self.assertRaises(RuntimeError):
            main.parse_vtt('WEBVTT\n\n')

    def test_fall_through_empty_results(self):
        with patch.object(main, 'library_captions', lambda *_: ([], 'en', [])), \
             patch.object(main, 'invidious_caption_fallback', lambda *_: ([dict(text='Hi', start=0, duration=2)], 'en', ['en'])):
            result = main.extract(main.ExtractRequest(url='https://youtu.be/M7lc1UVf-VE'))
            self.assertEqual(result['transcript'], 'Hi')

    def test_language(self):
        self.assertEqual(main.choose_language(['de', 'zh-Hant'], 'zh-Hans'), 'zh-Hant')
        with self.assertRaises(RuntimeError):
            main.choose_language(['de'], 'en')
