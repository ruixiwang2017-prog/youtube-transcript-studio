import test from 'node:test'
import assert from 'node:assert/strict'
import {parseVtt,videoId,clock,extractVideo} from '../frontend/src/captions.ts'

const input = 'https://www.youtube.com/watch?v=QNiaoD5RxPA&t=141s'
const raw = 'WEBVTT\r\n\r\n1\r\n00:00:00.000 --> 00:01.500 align:start\r\n<i>开头</i>\r\nA &amp; B'
const options = {language:'auto', include_timestamps:true, add_paragraphs:true}
test('extract the ID only from YouTube links',()=>{
  for (const link of [input,'youtu.be/QNiaoD5RxPA','https://m.youtube.com/shorts/QNiaoD5RxPA'])
    assert.equal(videoId(link),'QNiaoD5RxPA')
  assert.throws(()=>videoId('https://example.org/?url='+input))
})
test('preserve the first line, decode text and use precise subtitle timestamps',()=>{
  assert.deepEqual(parseVtt(raw),[{start:0,duration:1.5,text:'开头 A & B'}])
  assert.equal(clock(0,'srt'),'00:00:00,000')
  assert.equal(clock(3599.9999,'vtt'),'01:00:00.000')
  assert.throws(()=>parseVtt('WEBVTT'))
})
test('recover from a server error using only a fixed caption host',async t=>{
  t.mock.method(globalThis,'fetch',async url=>{
    if(url==='/api/extract') return new Response('unavailable',{status:503})
    assert.equal(new URL(url).origin,'https://yt.chocolatemoo53.com')
    if(url.includes('?label=')) return new Response(raw)
    return Response.json({captions:[{languageCode:'zh-Hans',label:'Chinese',url:'https://example.net/'}]})
  })
  const data = await extractVideo('/api/extract',input,options,()=>{})
  assert.equal(data.transcript,'[00:00:00] 开头 A & B')
  assert.equal(data.source,'browser')
})
test('a healthy response does not contact the backup',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({
    video_id:'QNiaoD5RxPA',items:parseVtt(raw),transcript:'开头 A & B'
  }))
  await extractVideo('/api/extract',input,options,()=>assert.fail())
  assert.equal(mock.mock.callCount(),1)
})
