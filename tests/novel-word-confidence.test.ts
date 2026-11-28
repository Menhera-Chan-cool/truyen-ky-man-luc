import {expect,it} from 'vitest';
import {lookupArtifact,lookupStatusMessage,type AlignmentArtifact} from '../src/lib/novel-lookup';
function fixture(score=.95,margin=.1):AlignmentArtifact{
 const vi='Thật diệu tuyệt.',en='Wonderful flowers.';
 return {schema:1,codec:'reader-dom-1',algorithm:'test',chapterId:'chapter-1',createdAt:'',editions:{vi:{text:vi,revision:1,versionId:'00000000-0000-4000-8000-000000000001',hash:'a'.repeat(64),words:[{start:5,end:15}]},en:{text:en,revision:1,versionId:'00000000-0000-4000-8000-000000000002',hash:'b'.repeat(64)}},groups:[{id:'0',section:'story',score,margin,vi:{start:0,end:vi.length},en:{start:0,end:en.length},links:[{vi:[10,15],en:[10,17],score:.64}]}]};
}
function query(a:AlignmentArtifact,quote:string){const start=a.editions.en.text.indexOf(quote);return lookupArtifact(a,{chapterId:a.chapterId,locale:'en',revision:1,start,end:start+quote.length,text:quote});}
it.each([[.499,-.03],[.8,-.03],[.49,.1]])('does not advertise a strong token vote inside an unreliable prose group: %s/%s',(score,margin)=>{
 const r=query(fixture(score,margin),'flowers');expect(r.status).toBe('context-only');expect(r.passages.flatMap(p=>p.highlights)).toEqual([]);
});
it('rejects a target compound claimed more strongly by another content word',()=>{
 const a=fixture();a.groups[0].links.push({vi:[5,7],en:[0,9],score:.99});
 const r=query(a,'flowers');expect(r.status).toBe('context-only');expect(r.passages.flatMap(p=>p.highlights)).toEqual([]);
});
it('keeps a supported word in a reliable prose group',()=>{
 const r=query(fixture(),'flowers');expect(r.passages[0].highlights).toHaveLength(1);
});
it('does not bypass parent confidence when a single word fills the entire group',()=>{
 const a=fixture(.49,-.03);a.editions.en.text='flowers';a.groups[0].en={start:0,end:7};a.groups[0].links=[{vi:[10,15],en:[0,7],score:.95}];
 expect(query(a,'flowers').status).toBe('context-only');
});
it('does not present disconnected word votes as one complete partial prose phrase',()=>{
 const a=fixture(),vi='Đỏ rất lâu rồi xanh.',en='The red blue colors shine.';
 a.editions.vi={...a.editions.vi,text:vi,words:undefined};a.editions.en={...a.editions.en,text:en};
 a.groups[0]={...a.groups[0],vi:{start:0,end:vi.length},en:{start:0,end:en.length},links:[{vi:[0,2],en:[4,7],score:.9},{vi:[15,19],en:[8,12],score:.9}]};
 const r=query(a,'red blue');expect(r.status).toBe('uncertain');expect(r.passages.flatMap(p=>p.highlights)).toHaveLength(2);
});
it.each([['flowers','hoa'],['thoughts','ý']])('separates a noisy Vietnamese compound only with complete independent word evidence: %s',(source,expected)=>{
 const a=fixture(),vi='lời hoa ý gấm',en='words flowers thoughts brocade';
 a.editions.vi={...a.editions.vi,text:vi,words:[{start:0,end:3},{start:4,end:9},{start:10,end:13}]};a.editions.en={...a.editions.en,text:en};
 a.groups[0]={...a.groups[0],vi:{start:0,end:vi.length},en:{start:0,end:en.length},links:[{vi:[0,3],en:[0,5],score:.95},{vi:[4,7],en:[6,13],score:.7},{vi:[8,9],en:[14,22],score:.99},{vi:[10,13],en:[23,30],score:.95}]};
 const r=query(a,source);expect(r.passages.flatMap(p=>p.highlights.map(s=>vi.slice(s.start,s.end)))).toEqual([expected]);
 const start=vi.indexOf(expected),reverse=lookupArtifact(a,{chapterId:a.chapterId,locale:'vi',revision:1,start,end:start+expected.length,text:expected});
 expect(reverse.passages.flatMap(p=>p.highlights.map(s=>en.slice(s.start,s.end)))).toEqual([source]);
 const both=lookupArtifact(a,{chapterId:a.chapterId,locale:'vi',revision:1,start:4,end:9,text:'hoa ý'});
 expect(both.passages.flatMap(p=>p.highlights.map(s=>en.slice(s.start,s.end)))).toEqual(['flowers thoughts']);
});
it('blocks word projection onto words already claimed by disjoint phrase pairs or labels',()=>{
 const vi='Xin đại vương khoan tha cho hắn để tỏ cái đức rộng rãi.',en='I beg the Great King to show mercy and pardon him,';
 const at=(t:string,q:string):[number,number]=>[t.indexOf(q),t.indexOf(q)+q.length];
 const span=(t:string,q:string)=>({start:t.indexOf(q),end:t.indexOf(q)+q.length});
 const make=(extra:{phrasePairs?:AlignmentArtifact['groups'][number]['phrasePairs'];labelled?:AlignmentArtifact['groups'][number]['labelled']}):AlignmentArtifact=>({
  schema:1,codec:'reader-dom-1',algorithm:'test',chapterId:'chapter-8',createdAt:'',
  editions:{vi:{text:vi,revision:1,versionId:'00000000-0000-4000-8000-000000000001',hash:'a'.repeat(64)},en:{text:en,revision:1,versionId:'00000000-0000-4000-8000-000000000002',hash:'b'.repeat(64)}},
  groups:[{id:'0',section:'story',score:.66,margin:.22,vi:{start:0,end:vi.length},en:{start:0,end:en.length},
   links:[{vi:at(vi,'tỏ'),en:at(en,'show'),score:1},{vi:at(vi,'đức'),en:at(en,'mercy'),score:.99},{vi:at(vi,'hắn'),en:at(en,'him'),score:.72}],...extra}],
 });
 const q='rộng rãi',s=vi.indexOf(q);
 const viaPhrase=lookupArtifact(make({phrasePairs:[{from:'vi',vi:span(vi,'tha cho'),en:span(en,'pardon'),score:.73,margin:.23}]}),{chapterId:'chapter-8',locale:'vi',revision:1,start:s,end:s+q.length,text:q});
 expect(viaPhrase.status).toBe('context-only');
 expect(viaPhrase.passages.flatMap(p=>p.highlights)).toEqual([]);
 const viaLabel=lookupArtifact(make({labelled:[{vi:span(vi,'khoan tha'),en:span(en,'show mercy and pardon')}]}),{chapterId:'chapter-8',locale:'vi',revision:1,start:s,end:s+q.length,text:q});
 expect(viaLabel.status).toBe('context-only');
 expect(viaLabel.passages.flatMap(p=>p.highlights)).toEqual([]);
 // Positive control: an unclaimed gap word beside an anchor can still be projected.
 const plain=lookupArtifact(make({}),{chapterId:'chapter-8',locale:'vi',revision:1,start:s,end:s+q.length,text:q});
 expect(plain.passages.flatMap(p=>p.highlights.map(h=>en.slice(h.start,h.end)))).toEqual(['pardon']);
});
it('abstains with a whole-phrase hint when a sub-word resolves only to the whole multi-word phrase counterpart',()=>{
 const vi='Bởi vậy người dân càng kính tin,',en='For this reason the people revered and trusted them all the more,';
 const span=(t:string,q:string)=>({start:t.indexOf(q),end:t.indexOf(q)+q.length});
 const at=(t:string,q:string):[number,number]=>[t.indexOf(q),t.indexOf(q)+q.length];
 const a:AlignmentArtifact={
  schema:1,codec:'reader-dom-1',algorithm:'test',chapterId:'chapter-15',createdAt:'',
  editions:{
   vi:{text:vi,revision:1,versionId:'00000000-0000-4000-8000-000000000001',hash:'a'.repeat(64),words:[span(vi,'Bởi vậy'),span(vi,'người dân'),span(vi,'càng'),span(vi,'kính'),span(vi,'tin')]},
   en:{text:en,revision:1,versionId:'00000000-0000-4000-8000-000000000002',hash:'b'.repeat(64)},
  },
  groups:[{id:'0',section:'story',score:.76,margin:.3,vi:{start:0,end:vi.length},en:{start:0,end:en.length},
   links:[{vi:[vi.indexOf('Bởi'),vi.indexOf('Bởi')+1],en:at(en,'For'),score:.99999},{vi:at(vi,'vậy'),en:at(en,'reason'),score:1},{vi:at(vi,'người'),en:at(en,'the'),score:1}],
   phrasePairs:[{from:'en',vi:span(vi,'Bởi vậy'),en:span(en,'For this reason'),score:.72,margin:.38},{from:'vi',vi:span(vi,'Bởi vậy'),en:span(en,'For this reason'),score:.72,margin:.19}]}],
 };
 const rs=en.indexOf('reason'),wordOnly=lookupArtifact(a,{chapterId:'chapter-15',locale:'en',revision:1,start:rs,end:rs+'reason'.length,text:'reason'});
 expect(wordOnly.status).toBe('context-only');
 expect(wordOnly.passages.flatMap(p=>p.highlights)).toEqual([]);
 expect(wordOnly.phraseSuggestion).toBe('For this reason');
 expect(wordOnly.phraseSuggestionSpan).toEqual(span(en,'For this reason'));
 expect(lookupStatusMessage(wordOnly,'en')).toContain('For this reason');
 expect(lookupStatusMessage(wordOnly,'vi')).toContain('For this reason');
 const ps=en.indexOf('For this reason'),whole=lookupArtifact(a,{chapterId:'chapter-15',locale:'en',revision:1,start:ps,end:ps+'For this reason'.length,text:'For this reason'});
 expect(whole.passages.flatMap(p=>p.highlights.map(h=>vi.slice(h.start,h.end)))).toEqual(['Bởi vậy']);
 expect(whole.phraseSuggestion).toBeUndefined();
 // Positive control: a sub-word whose literal counterpart is strictly inside a wider phrase still highlights it ("lý do" in "for this reason").
 const litVi='vì lý do này họ đi,',litEn='for this reason they went,';
 const litA:AlignmentArtifact={
  schema:1,codec:'reader-dom-1',algorithm:'test',chapterId:'chapter-1',createdAt:'',
  editions:{
   vi:{text:litVi,revision:1,versionId:'00000000-0000-4000-8000-000000000001',hash:'a'.repeat(64),words:[span(litVi,'vì'),span(litVi,'lý do'),span(litVi,'này'),span(litVi,'họ'),span(litVi,'đi')]},
   en:{text:litEn,revision:1,versionId:'00000000-0000-4000-8000-000000000002',hash:'b'.repeat(64)},
  },
  groups:[{id:'0',section:'story',score:.8,margin:.3,vi:{start:0,end:litVi.length},en:{start:0,end:litEn.length},
   links:[{vi:at(litVi,'vì'),en:at(litEn,'for'),score:.99},{vi:at(litVi,'lý do'),en:at(litEn,'reason'),score:1},{vi:at(litVi,'này'),en:at(litEn,'this'),score:.99}],
   phrasePairs:[{from:'en',vi:span(litVi,'vì lý do này'),en:span(litEn,'for this reason'),score:.8,margin:.3}]}],
 };
 const lr=litEn.indexOf('reason'),litRes=lookupArtifact(litA,{chapterId:'chapter-1',locale:'en',revision:1,start:lr,end:lr+'reason'.length,text:'reason'});
 expect(litRes.passages.flatMap(p=>p.highlights.map(h=>litVi.slice(h.start,h.end)))).toEqual(['lý do']);
 expect(litRes.phraseSuggestion).toBeUndefined();
 // Positive control: determiner + noun phrase where the headword has no direct link ("the inn" ↔ "nhà trọ") keeps projected highlight.
 const innVi='trở về nhà trọ.',innEn='back to the inn.';
 const innA:AlignmentArtifact={
  schema:1,codec:'reader-dom-1',algorithm:'test',chapterId:'chapter-1',createdAt:'',
  editions:{
   vi:{text:innVi,revision:1,versionId:'00000000-0000-4000-8000-000000000001',hash:'a'.repeat(64),words:[span(innVi,'trở'),span(innVi,'về'),span(innVi,'nhà trọ')]},
   en:{text:innEn,revision:1,versionId:'00000000-0000-4000-8000-000000000002',hash:'b'.repeat(64)},
  },
  groups:[{id:'0',section:'story',score:.8,margin:.3,vi:{start:0,end:innVi.length},en:{start:0,end:innEn.length},
   links:[{vi:at(innVi,'trở'),en:at(innEn,'back'),score:1},{vi:at(innVi,'về'),en:at(innEn,'to'),score:1},{vi:[innVi.indexOf('nhà'),innVi.indexOf('nhà')+3],en:at(innEn,'the'),score:.999}],
   phrasePairs:[{from:'en',vi:span(innVi,'nhà trọ'),en:span(innEn,'the inn'),score:.77,margin:.24}],
   labelled:[{vi:span(innVi,'nhà trọ'),en:span(innEn,'inn')}]}],
 };
 const ii=innEn.indexOf('inn'),innRes=lookupArtifact(innA,{chapterId:'chapter-1',locale:'en',revision:1,start:ii,end:ii+3,text:'inn'});
 expect(innRes.passages.flatMap(p=>p.highlights.map(h=>innVi.slice(h.start,h.end)))).toEqual(['nhà trọ']);
 expect(innRes.phraseSuggestion).toBeUndefined();
});
