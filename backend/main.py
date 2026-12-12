from __future__ import annotations
import json
import logging
import os
import re
from html import unescape
from urllib.request import Request as UrlRequest, urlopen
from urllib.parse import quote
from pathlib import Path
from requests import Session
from fastapi import FastAPI, Request, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

try:
    from youtube_transcript_api import YouTubeTranscriptApi
except Exception:
    YouTubeTranscriptApi = None
try:
    import yt_dlp
except Exception:
    yt_dlp = None

app = FastAPI(title='YouTube Transcript Studio', version='1.0.0')
app.add_middleware(CORSMiddleware, allow_origins=['*'], allow_methods=['*'], allow_headers=['*'])

class ExtractRequest(BaseModel):
    url: str
    language: str = 'auto'
    include_timestamps: bool = False
    clean: bool = False
    remove_fillers: bool = False
    add_paragraphs: bool = True
    preserve_original: bool = True

def video_id(url: str) -> str:
    patterns = [r'youtube\.com/watch\?[^#]*v=([\w-]{11})', r'youtu\.be/([\w-]{11})', r'youtube\.com/(?:shorts|live)/([\w-]{11})']
    for pattern in patterns:
        match = re.search(pattern, url, re.I)
        if match: return match.group(1)
    raise HTTPException(422, 'Enter a valid YouTube watch, short, live, or youtu.be URL.')

def clean_text(text: str, lang: str, remove_fillers: bool) -> str:
    text = re.sub(r'\s+', ' ', text).strip()
    if remove_fillers and not lang.startswith(('zh', 'ja', 'ko')):
        text = re.sub(r'\b(?:um+|uh+|er+|like)(?=\s|[,.;!?]|$)', '', text, flags=re.I)
        text = re.sub(r'\s{2,}', ' ', text)
    return text.strip()

def timestamp(sec: float) -> str:
    total = int(sec); h, rem = divmod(total, 3600); m, s = divmod(rem, 60)
    return f'{h:02d}:{m:02d}:{s:02d}'

def direct_caption_fallback(vid: str, language: str):
    request = UrlRequest(f'https://www.youtube.com/watch?v={vid}', headers={'User-Agent': 'Mozilla/5.0'})
    page = urlopen(request, timeout=12).read().decode('utf-8', 'ignore')
    match = re.search(r'"captionTracks":(\[.*?\])', page)
    if not match: raise RuntimeError('No captionTracks in player response')
    tracks = json.loads(match.group(1).replace('\\u0026', '&'))
    if language == 'auto':
        track = next((t for t in tracks if t.get('languageCode') in ('en', 'zh-Hans', 'zh-Hant')), tracks[0])
    else:
        track = next((t for t in tracks if t.get('languageCode') == language), None)
        if track is None: raise RuntimeError('Requested language track is unavailable')
    xml = urlopen(UrlRequest(track['baseUrl'], headers={'User-Agent': 'Mozilla/5.0'}), timeout=12).read().decode('utf-8', 'ignore')
    items = []
    for start, duration, text in re.findall(r'<text start="([^"]+)"(?: dur="([^"]+)")?>(.*?)</text>', xml, re.S):
        text = re.sub(r'<[^>]+>', '', unescape(text)).replace('&#39;', "'").strip()
        if text: items.append({'text': text, 'start': float(start), 'duration': float(duration or 0)})
    if not items: raise RuntimeError('Caption XML was empty')
    return items, track.get('languageCode', language), [t.get('languageCode') for t in tracks]

def ytdlp_caption_fallback(vid: str, language: str):
    if not yt_dlp: raise RuntimeError('yt-dlp is unavailable')
    options = {
        'socket_timeout': 6,
        'retries': 0,
        'extractor_retries': 0,
        'quiet': True,
        'no_warnings': True,
        'skip_download': True,
        'noplaylist': True,
        'extractor_args': {'youtube': {'player_client': ['android']}},
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(f'https://www.youtube.com/watch?v={vid}', download=False)
    tracks = {**(info.get('automatic_captions') or {}), **(info.get('subtitles') or {})}
    tracks.pop('live_chat', None)
    key = choose_language(list(tracks), language)
    for choice in tracks[key]:
        if choice.get('ext') == 'vtt':
            return read_vtt(choice['url']), key, list(tracks)
    raise RuntimeError('Missing WebVTT track')


def choose_language(keys, language):
    if not keys:
        raise RuntimeError('No captions')
    if language == 'auto':
        return next((k for k in ('en', 'zh-Hans', 'zh-Hant') if k in keys), keys[0])
    if language in keys:
        return language
    match = next((k for k in keys if k.split('-')[0] == language.split('-')[0]), None)
    if not match:
        raise RuntimeError('Language unavailable')
    return match


def parse_vtt(raw):
    def seconds(value):
        total = 0
        for part in value.split(':'):
            total = total * 60 + float(part)
        return total

    clock = r'((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})'
    timing = re.compile(rf'^{clock}[ \t]+-->[ \t]+{clock}(?:[ \t].*)?$', re.M)
    items = []
    for block in re.split(r'\n[ \t]*\n', raw.replace('\r\n', '\n').replace('\r', '\n')):
        match = timing.search(block)
        if not match or block.startswith('NOTE'):
            continue
        start, end = map(seconds, match.groups())
        text = unescape(re.sub(r'<[^>]+>', '', block[match.end():]))
        text = ' '.join(text.split())
        if text and end > start:
            items.append(dict(text=text, start=start, duration=end-start))
    if not items:
        raise RuntimeError('Empty WebVTT')
    return items


def read_vtt(url):
    with urlopen(UrlRequest(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=10) as response:
        return parse_vtt(response.read().decode('utf-8', 'replace'))


def report_failure(provider, exc):
    logging.warning('Caption source %s failed (%s, %s)', provider, type(exc).__name__, getattr(exc, 'code', '-'))


def invidious_caption_fallback(vid: str, language: str):
    for base in ('https://yt.chocolatemoo53.com', 'https://inv.nadeko.net', 'https://invidious.nerdvpn.de'):
        try:
            url = f'{base}/api/v1/captions/{vid}'
            with urlopen(UrlRequest(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=6) as response:
                captions = json.load(response)['captions']
            codes = [c['languageCode'] for c in captions]
            key = choose_language(codes, language)
            matches = [c for c in captions if c['languageCode'] == key]
            for track in matches[:2]:
                try:
                    label = quote(track['label'], safe='')
                    return read_vtt(f'{url}?label={label}&fmt=vtt'), key, codes
                except Exception as exc:
                    report_failure(base, exc)
        except Exception as exc:
            report_failure(base, exc)
    raise RuntimeError('Caption services unavailable')


class CaptionSession(Session):
    def request(self, *args, **kwargs):
        kwargs.setdefault('timeout', 7)
        return super().request(*args, **kwargs)


def library_captions(vid, language):
    with CaptionSession() as session:
        tracks = list(YouTubeTranscriptApi(http_client=session).list(vid))
        codes = [track.language_code for track in tracks]
        key = choose_language(codes, language)
        track = next(t for t in tracks if t.language_code == key)
        return [dict(text=x.text, start=x.start, duration=x.duration) for x in track.fetch() if x.text.strip()], key, codes


def get_items(vid: str, language: str):
    for provider in (library_captions, invidious_caption_fallback, direct_caption_fallback, ytdlp_caption_fallback):
        try:
            items, lang, available = provider(vid, language)
            if items:
                return items, lang, available, provider.__name__
        except Exception as exc:
            report_failure(provider.__name__, exc)
    raise HTTPException(503, 'Could not retrieve captions. Check the video and language or try again later.')


@app.post('/api/extract')
def extract(req: ExtractRequest):
    vid = video_id(req.url)
    items, lang, available, source = get_items(vid, req.language)
    original = '\n'.join(i['text'] for i in items)
    display = '\n\n'.join(clean_text(i['text'], lang, req.remove_fillers) for i in items) if req.add_paragraphs else ' '.join(clean_text(i['text'], lang, req.remove_fillers) for i in items)
    if req.include_timestamps:
        display = '\n'.join(f'[{timestamp(i["start"])}] {clean_text(i["text"], lang, req.remove_fillers)}' for i in items)
    return {'source': source, 'video_id': vid, 'video_url': f'https://www.youtube.com/watch?v={vid}', 'title': 'Transcript ready', 'channel': 'YouTube', 'thumbnail': f'https://i.ytimg.com/vi/{vid}/hqdefault.jpg', 'language': lang, 'available_languages': available, 'items': items, 'original': original, 'transcript': display, 'word_count': len(display.split())}

@app.post('/api/transcribe-local')
async def transcribe_local(request: Request):
    try:
        from faster_whisper import WhisperModel
    except ImportError: raise HTTPException(503, 'Optional faster-whisper is not installed. Subtitles remain fully available.')
    data = await request.body(); temp = Path('backend') / '.upload-local-audio'
    temp.write_bytes(data)
    try:
        model = WhisperModel('small', device='auto', compute_type='int8')
        segments, info = model.transcribe(str(temp))
        items = [{'text': s.text.strip(), 'start': s.start, 'duration': s.end-s.start} for s in segments]
        return {'language': info.language, 'items': items, 'original': '\n'.join(x['text'] for x in items), 'transcript': '\n\n'.join(x['text'] for x in items), 'word_count': sum(len(x['text'].split()) for x in items)}
    finally:
        temp.unlink(missing_ok=True)

@app.get('/api/health')
def health(): return {'ok': True, 'revision': os.getenv('RENDER_GIT_COMMIT', '')[:8]}

frontend = Path(__file__).parent.parent / 'frontend' / 'dist'
if frontend.exists(): app.mount('/', StaticFiles(directory=frontend, html=True), name='frontend')

