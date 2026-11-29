"use client";
import {useEffect,useState,type ReactNode} from "react";
import {BookOpen,Bookmark,BookmarkCheck,X} from "lucide-react";
import {Panel} from "./Ui";
import {lookupArtifact,lookupStatusMessage,type ComparisonFocus,type LookupRequest,type LookupResult} from "../lib/novel-lookup";
import {readPreference,writePreference} from "../lib/db";
import {parseSavedLookups,SAVED_LOOKUPS_KEY,savedLookupId,toggleSavedLookup,type SavedLookup} from "../lib/reader-extras";
import type {Book} from '../lib/types';

export default function NovelLookup({request,onClose,onCompare,onSelectRequest,book,offline=false}:{request:LookupRequest;onClose:()=>void;onCompare:(focus?:ComparisonFocus)=>void;onSelectRequest?:(next:LookupRequest)=>void;book:Book;offline?:boolean}){
  const [result,setResult]=useState<LookupResult|null>(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
  const [downloaded,setDownloaded]=useState(false);
  const [saved,setSaved]=useState<SavedLookup[]>([]),[showSaved,setShowSaved]=useState(false);
  const L=(vi:string,en:string)=>request.locale==='vi'?vi:en;
  useEffect(()=>{
    let disposed=false;
    void readPreference(SAVED_LOOKUPS_KEY).then(v=>{if(!disposed)setSaved(parseSavedLookups(v));}).catch(()=>{});
    return()=>{disposed=true;};
  },[]);
  useEffect(()=>{
    let disposed=false;const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
    setResult(null);setError('');setDownloaded(false);
    const local=async()=>{
      const {readDownloadedAlignment}=await import('../lib/offline-alignment');
      const artifact=await readDownloadedAlignment(book,request.chapterId);return artifact?lookupArtifact(artifact,request):undefined;
    };
    void (async()=>{
      const {cachedChapterAlignment,warmChapterAlignment}=await import('../lib/offline-alignment');
      const cached=cachedChapterAlignment(book,request.chapterId);
      if(cached){if(!disposed)setResult(lookupArtifact(cached,request));return;}
      if(offline||navigator.onLine===false){
        const data=await local();if(!disposed){setResult(data??{status:'pending',targetLocale:request.locale==='vi'?'en':'vi',passages:[]});setDownloaded(!!data);}return;
      }
      // Warm this chapter's verified alignment in memory so subsequent lookups in the same chapter answer locally in <5ms.
      void warmChapterAlignment(book,request.chapterId);
      const response=await fetch('/api/novel-lookup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),signal:controller.signal});
      const data=await response.json();if(!response.ok&&response.status!==409)throw Error(response.status===400?'selection':'network');
      if(!Array.isArray(data.passages)||typeof data.status!=='string')throw Error('network');if(!disposed)setResult(data);
    })().catch(async e=>{
      if(disposed)return;
      if(e.message!=='selection'){try{const cached=await local();if(cached&&!disposed){setResult(cached);setDownloaded(true);return;}}catch{}}
      if(!disposed)setError(e.message==='selection'?'selection':'network');
    }).finally(()=>clearTimeout(timeout));
    return()=>{disposed=true;clearTimeout(timeout);controller.abort();};
  },[request,attempt,book,offline]);
  const message=result&&lookupStatusMessage(result,request.locale);
  function marked(p:LookupResult['passages'][number]){
    const pieces:ReactNode[]=[];
    const cuts=[...new Set([0,p.target.text.length,...(p.target.breaks??[]).map(b=>b-p.target.start),...p.highlights.flatMap(s=>[s.start-p.target.start,s.end-p.target.start])])].filter(pnt=>pnt>=0&&pnt<=p.target.text.length).sort((a,b)=>a-b);
    for(let i=0;i<cuts.length-1;i++){
      const a=cuts[i],b=cuts[i+1],value=p.target.text.slice(a,b);
      const highlighted=p.highlights.some(s=>s.start<=p.target.start+a&&s.end>=p.target.start+b);
      pieces.push(highlighted?<mark key={'m'+i}>{value}</mark>:value);
      if(p.target.breaks?.includes(p.target.start+b))pieces.push(<br key={'b'+i}/>);
    }
    return pieces;
  }
  function compare(){
    const p=result?.passages[0];
    if(!p||!result?.targetRevision){onCompare();return;}
    const source={start:request.start,end:request.end,text:request.text,revision:request.revision};
    const span=p.highlights[0]??p.target;
    const target={...span,text:p.target.text.slice(span.start-p.target.start,span.end-p.target.start),revision:result.targetRevision};
    onCompare(request.locale==='vi'?{vi:source,en:target}:{en:source,vi:target});
  }
  const terms=result?.passages.flatMap(p=>p.highlights.map(s=>{
    const points=[s.start,...(p.target.breaks??[]).filter(b=>b>s.start&&b<s.end),s.end];
    return points.slice(0,-1).map((a,i)=>p.target.text.slice(a-p.target.start,points[i+1]-p.target.start)).join(' ').replace(/\s+/g,' ');
  }))??[];
  const currentId=savedLookupId(request.chapterId,request.locale,request.start,request.end);
  const isSaved=saved.some(x=>x.id===currentId);
  function persistSaved(next:SavedLookup[]){setSaved(next);void writePreference(SAVED_LOOKUPS_KEY,next).catch(()=>{});}
  function onToggleSave(){
    const target=(terms.join(' · ')||result?.passages[0]?.target.text||'').trim().slice(0,4000);
    if(!target)return;
    persistSaved(toggleSavedLookup(saved,{id:currentId,chapterId:request.chapterId,locale:request.locale,revision:request.revision,start:request.start,end:request.end,source:request.text,target,at:Date.now()}));
  }
  const sourceCuts=[...new Set([request.start,...(Array.isArray(result?.sourceBreaks)?result.sourceBreaks:[]).filter(b=>Number.isSafeInteger(b)&&b>request.start&&b<request.end),request.end])].sort((a,b)=>a-b);
  return <div className="novel-lookup"><Panel title={L('Tra trong hai bản Novel','Look up in both Novel editions')} onClose={onClose} closeLabel={L('Đóng','Close')}>
    <div className="lookup-scroll">
      <p className="lookup-direction">{request.locale.toUpperCase()} → {request.locale==='vi'?'EN':'VI'}</p>
      <blockquote className="lookup-source">{sourceCuts.slice(0,-1).map((a,i)=><span key={a}>{request.text.slice(a-request.start,sourceCuts[i+1]-request.start)}{i<sourceCuts.length-2&&<br/>}</span>)}</blockquote>
      {!result&&!error&&<p role="status">{L('Đang tìm phần tương ứng…','Finding the corresponding passage…')}</p>}
      {error&&<div role="alert"><p>{error==='selection'?L('Hãy chọn đoạn ngắn hơn, tối đa 2.000 ký tự.','Choose a shorter passage, up to 2,000 characters.'):L('Chưa tải được kết quả. Hãy thử lại.','Could not load the result. Please try again.')}</p><button className="secondary-button" onClick={()=>setAttempt(a=>a+1)}>{L('Thử lại','Retry')}</button></div>}
      {result&&<>
        {downloaded&&<p className="tiny muted">{L('Dùng dữ liệu đã tải trên thiết bị','Using data downloaded on this device')}</p>}
        {offline&&result.status==='pending'&&<p>{L('Chưa tải dữ liệu tra của chương này. Hãy cập nhật bản tải khi có mạng.','Lookup data for this chapter has not been downloaded. Update the download when online.')}</p>}
        {message&&(result.phraseSuggestion&&result.phraseSuggestionSpan&&onSelectRequest
          ?<div className="lookup-suggestion"><p role="status">{message}</p><button type="button" className="secondary-button" onClick={()=>onSelectRequest({...request,...result.phraseSuggestionSpan!,text:result.phraseSuggestion!})}>{L(`Tra “${result.phraseSuggestion}”`,`Look up “${result.phraseSuggestion}”`)}</button></div>
          :<p role="status">{message}</p>)}
        {result.passages.length>0&&<>
          <p className="lookup-confidence">{result.status==='uncertain'?L('Chưa chắc chắn · gợi ý tự động','Uncertain · automatic suggestion'):L('Gợi ý đối ứng trong sách','Suggested counterpart in the book')}</p>
          {terms.length===1&&terms[0].length<=200&&<p className="lookup-terms">{terms[0]}</p>}
          {result.passages.map((p,i)=><div className="lookup-passage" key={i} lang={result.targetLocale}><p>{marked(p)}</p></div>)}
        </>}
      </>}
      {showSaved&&saved.length>0&&<div className="lookup-saved" aria-label={L('Các câu đã lưu','Saved lookups')}>
        {saved.map(item=><div className="lookup-saved-item" key={item.id}>
          <button type="button" className="lookup-saved-open" onClick={()=>{if(onSelectRequest&&item.chapterId===request.chapterId&&item.locale===request.locale&&item.revision===request.revision){onSelectRequest({chapterId:item.chapterId,locale:item.locale,revision:item.revision,start:item.start,end:item.end,text:item.source});setShowSaved(false);}}}>
            <span>{item.source.length>90?item.source.slice(0,90)+'…':item.source}</span>
            <small>{item.target.length>110?item.target.slice(0,110)+'…':item.target}</small>
          </button>
          <button type="button" className="lookup-saved-remove" aria-label={L('Xóa','Remove')} onClick={()=>persistSaved(saved.filter(x=>x.id!==item.id))}><X size={14}/></button>
        </div>)}
      </div>}
    </div>
    {result&&(result.passages.length>0||result.status!=='missing')&&<div className="lookup-actions">
      {result.passages.length>0
        ?<button className="secondary-button" onClick={compare}><BookOpen size={16}/>{L('Mở đối chiếu','Open comparison')}</button>
        :<button className="secondary-button" onClick={()=>onCompare()}>{L('Đối chiếu cả chương','Compare the whole chapter')}</button>}
      {result.passages.length>0&&<button type="button" className="secondary-button" onClick={onToggleSave} aria-pressed={isSaved}>
        {isSaved?<BookmarkCheck size={16}/>:<Bookmark size={16}/>}{isSaved?L('Đã lưu','Saved'):L('Lưu','Save')}
      </button>}
      {saved.length>0&&<button type="button" className="secondary-button" onClick={()=>setShowSaved(s=>!s)} aria-expanded={showSaved}>
        {L(`Đã lưu (${saved.length})`,`Saved (${saved.length})`)}
      </button>}
    </div>}
  </Panel></div>;
}
