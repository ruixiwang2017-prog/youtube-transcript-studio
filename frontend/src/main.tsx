import React, {useState} from 'react'; import {createRoot} from 'react-dom/client'; import {Clipboard, Download, FileText, Link2, Loader2, RotateCcw, Sparkles, WandSparkles} from 'lucide-react'; import './style.css';
import {clock, extractVideo, type Data} from './captions';
const API_BASE=(import.meta.env.VITE_API_BASE||'').replace(/\/$/,''); const api=(p:string)=>API_BASE+p;
function App(){const [url,setUrl]=useState(''); const [lang,setLang]=useState('auto'); const [timestamps,setTimestamps]=useState(false); const [clean,setClean]=useState(false); const [fillers,setFillers]=useState(false); const [paragraphs,setParagraphs]=useState(true); const [data,setData]=useState<Data|null>(null); const [busy,setBusy]=useState(false); const [error,setError]=useState('');
const [backup,setBackup]=useState(false)
async function extract(){
  if (busy || !url.trim()) return
  setBusy(true)
  setBackup(false)
  setError('')
  try {
    const result=await extractVideo(api('/api/extract'),url,{
      language:lang,include_timestamps:timestamps,clean,remove_fillers:fillers,add_paragraphs:paragraphs
    },()=>setBackup(true))
    setData(result)
  } catch (e:any) {
    setError(e.message)
  } finally {
    setBusy(false)
    setBackup(false)
  }
}
function download(ext:string){if(!data)return;let body=data.transcript,type='text/plain';if(ext==='json'){body=JSON.stringify(data,null,2);type='application/json'}if(ext==='srt'||ext==='vtt'){body=(ext==='vtt'?'WEBVTT\n\n':'')+data.items.map((x,i)=>`${ext==='srt'?i+1+'\n':''}${clock(x.start,ext)} --> ${clock(x.start+x.duration,ext)}\n${x.text}\n`).join('\n');type='text/plain'}const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([body],{type}));a.download=`youtube-transcript.${ext}`;a.click();URL.revokeObjectURL(a.href)}
return <main><header><div className="brand"><div className="logo"><Sparkles size={20}/></div><span>Transcript Studio</span></div><span className="pill">PUBLIC VIDEOS</span></header><section className="hero"><div className="eyebrow">YOUTUBE TRANSCRIPT WORKSPACE</div><h1>Turn any conversation<br/><em>into something useful.</em></h1><p>Extract, clean, and download YouTube transcripts in seconds.</p></section><section className="card extractor"><label className="label">VIDEO URL</label><div className="urlrow"><Link2 size={20}/><input disabled={busy} value={url} onChange={e=>{setUrl(e.target.value);setError("")}} onKeyDown={e=>e.key==='Enter'&&extract()} placeholder="Paste a YouTube video URL here..."/><button onClick={extract} disabled={busy||!url.trim()}>{busy?<Loader2 className="spin" size={18}/>:<WandSparkles size={18}/>} {busy?'Extracting…':'Extract transcript'}</button></div><div className="options"><label>Language <select value={lang} onChange={e=>setLang(e.target.value)}><option value="auto">Auto detect</option><option value="en">English</option><option value="zh-Hans">Chinese</option><option value="es">Spanish</option><option value="fr">French</option></select></label><Toggle text="Timestamps" value={timestamps} set={setTimestamps}/><Toggle text="Clean reading version" value={clean} set={setClean}/><Toggle text="Remove fillers" value={fillers} set={setFillers}/><Toggle text="Paragraphs" value={paragraphs} set={setParagraphs}/></div>{backup&&<p role="status">Trying a backup caption source…</p>}{error&&<div role="alert" className="error">{error}</div>}</section>{data&&<section className="workspace"><div className="meta card"><img src={data.thumbnail}/><div><div className="eyebrow">EXTRACTED TRANSCRIPT{data.source==="browser"?" · BACKUP":""}</div><h2>{data.title}</h2><p>{data.channel} · {data.language} · {data.word_count.toLocaleString()} words</p><a href={data.video_url} target="_blank">Open video ↗</a></div></div><div className="toolbar"><span>Transcript</span><small>{data.items.length} caption segments</small><div className="actions"><button onClick={()=>navigator.clipboard.writeText(data.transcript)}><Clipboard size={15}/> Copy</button><button onClick={()=>setData({...data,transcript:data.original})}><RotateCcw size={15}/> Restore original</button>{['txt','srt','vtt','json'].map(x=><button key={x} onClick={()=>download(x)}><Download size={15}/> {x.toUpperCase()}</button>)}</div></div><textarea className="transcript card" value={data.transcript} onChange={e=>setData({...data,transcript:e.target.value})}/></section>}{!data&&<div className="empty"><FileText size={32}/><h3>Your transcript will appear here</h3><p>Paste a public YouTube URL above to get started.</p></div>}<footer>For public videos with captions. If the server is slow or unavailable, your browser sends the video ID to yt.chocolatemoo53.com for captions.</footer></main>}
function Toggle(p:{text:string;value:boolean;set:(v:boolean)=>void}){return <label className="toggle"><input type="checkbox" checked={p.value} onChange={e=>p.set(e.target.checked)}/><span></span>{p.text}</label>} createRoot(document.getElementById('root')!).render(<App/>);

