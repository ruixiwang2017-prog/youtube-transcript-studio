type Item = {text:string; start:number; duration:number}
type Track = {label:string; languageCode:string}
type Options = {
  language:string; include_timestamps:boolean; clean:boolean
  remove_fillers:boolean; add_paragraphs:boolean
}
export type Data = {
  transcript:string; original:string; language:string; word_count:number; items:Item[]
  title:string; channel:string; thumbnail:string; available_languages:string[]
  video_url:string; video_id:string; source?:string
}

export function videoId(input:string) {
  const value = input.trim()
  let url:URL
  const invalid = new Error('Paste a valid YouTube video URL.')
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value)
  } catch { throw invalid }
  const host = url.hostname.replace(/^www\./,'')
  const [,kind,part] = url.pathname.split('/')
  let id
  if (host === 'youtu.be') id = kind
  if (['youtube.com','m.youtube.com','music.youtube.com','youtube-nocookie.com'].includes(host)) {
    if (kind === 'watch') id = url.searchParams.get('v')
    if (['shorts','embed','live'].includes(kind)) id = part
  }
  if (!id || !/^[\w-]{11}$/.test(id)) throw invalid
  return id
}

function decode(text:string) {
  const entities:Record<string,string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}
  return text.replace(/<[^>]+>/g,'').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi,(all,key:string)=>{
    if (key[0] !== '#') return entities[key.toLowerCase()]
    const n = Number(key.slice(1).replace(/^x/i,'0x'))
    return n <= 0x10ffff ? String.fromCodePoint(n) : all
  }).replace(/\s+/g,' ').trim()
}

export function parseVtt(raw:string) {
  const seconds = (time:string) => time.split(':').reduce((n,v)=>n*60+Number(v),0)
  const items:Item[] = []
  for (const block of raw.replace(/\r\n?/g,'\n').split(/\n[ \t]*\n/)) {
    if (block.startsWith('NOTE')) continue
    const timing = /^((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})[ \t]+-->[ \t]+((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})(?:[ \t].*)?$/m.exec(block)
    if (!timing) continue
    const start = seconds(timing[1]), duration = seconds(timing[2])-start
    const text = decode(block.slice(timing.index+timing[0].length))
    if (text && Number.isFinite(start+duration) && duration>0) items.push({text,start,duration})
  }
  if (!items.length) throw new Error('Empty captions')
  return items
}

export function clock(s:number,format?:string) {
  const ms = format ? Math.round(s*1000) : Math.floor(s)*1000
  const time = [ms/3600000,ms/60000%60,ms/1000%60].map(v=>String(Math.floor(v)).padStart(2,'0')).join(':')
  return format ? time+(format==='vtt'?'.':',')+String(ms%1000).padStart(3,'0') : time
}

function formatResult(id:string,items:Item[],language:string,codes:string[],options:Options):Data {
  const transcript = items.map(item=>{
    let text = item.text
    if (options.remove_fillers && !/^(zh|ja|ko)/.test(language)) {
      text = text.replace(/\b(?:um+|uh+|er+|like)(?=\s|[,.;!?]|$)/gi,'').replace(/\s+/g,' ').trim()
    }
    return options.include_timestamps ? '['+clock(item.start)+'] '+text : text
  }).join(options.include_timestamps ? '\n' : options.add_paragraphs ? '\n\n' : ' ')
  return {
    video_id:id, video_url:'https://www.youtube.com/watch?v='+id, title:'Transcript ready',
    channel:'YouTube', thumbnail:'https://i.ytimg.com/vi/'+id+'/hqdefault.jpg',
    language, available_languages:codes, items, original:items.map(i=>i.text).join('\n'),
    transcript, word_count:transcript.match(/\S+/g)?.length || 0, source:'browser'
  }
}

async function backup(id:string,options:Options,signal:AbortSignal) {
  const url = 'https://yt.chocolatemoo53.com/api/v1/captions/'+id
  async function request(query='') {
    const r = await fetch(url+query,{signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
    if (!r.ok) throw new Error('Caption service unavailable')
    return r
  }
  const tracks:Track[] = (await (await request()).json()).captions
  const codes = tracks.map(t=>t.languageCode)
  const wanted = options.language
  const language = wanted==='auto'
    ? ['en','zh-Hans','zh-Hant'].find(k=>codes.includes(k)) || codes[0]
    : codes.includes(wanted) ? wanted : codes.find(k=>k.split('-')[0]===wanted.split('-')[0])
  if (!language) throw new Error('Language unavailable')
  for (const track of tracks.filter(t=>t.languageCode===language).slice(0,2)) {
    try {
      const result = await request('?label='+encodeURIComponent(track.label)+'&fmt=vtt')
      return formatResult(id,parseVtt(await result.text()),language,codes,options)
    } catch (err) {
      if (signal.aborted) throw err
    }
  }
  throw new Error('No readable captions')
}

export async function extractVideo(api:string,input:string,options:Options,onBackup:()=>void) {
  const id = videoId(input)
  const controller = new AbortController()
  const signal = controller.signal
  const timeout = setTimeout(()=>controller.abort(),75000)
  let startBackup!:()=>void
  const ready = new Promise<void>(resolve=>{startBackup=resolve})
  const delay = setTimeout(startBackup,6000)
  async function primary():Promise<Data> {
    const r = await fetch(api,{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...options,url:'https://www.youtube.com/watch?v='+id,preserve_original:true})})
    if (!r.ok) throw new Error('Server unavailable')
    const data:Data = await r.json()
    if (data.video_id!==id || !data.transcript?.trim() || !Array.isArray(data.items) ||
        !data.items.length || !data.items.every(item=>typeof item.text==='string' && Number.isFinite(item.start) && Number.isFinite(item.duration))) {
      throw new Error('Invalid response')
    }
    return data
  }
  try {
    const main = primary().catch(error=>{startBackup();throw error})
    const alternate = ready.then(()=>{
      onBackup()
      return backup(id,options,signal)
    })
    return await Promise.any([main,alternate])
  } catch {
    throw new Error(options.language==='auto'
      ? 'Could not load captions. Check that the video is public and has captions, then try again.'
      : 'Could not load captions in this language. Try Auto detect or retry later.')
  } finally {
    clearTimeout(delay)
    clearTimeout(timeout)
    controller.abort()
  }
}
