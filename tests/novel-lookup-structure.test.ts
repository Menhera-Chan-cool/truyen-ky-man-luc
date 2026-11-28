import {it,expect} from 'vitest';
import {lookupArtifact,type AlignmentArtifact} from '../src/lib/novel-lookup';
import {alignmentStructure,notePair} from '../src/lib/novel-lookup-structure';
import {viMatchesPinyin,vietnameseReadings,spellings} from '../src/lib/sino-names';
function fixture(vi:string[],en:string[]):AlignmentArtifact{
 const edition=(parts:string[],revision:number)=>({text:parts.join(''),breaks:parts.slice(0,-1).map((_,i)=>parts.slice(0,i+1).join('').length),revision,versionId:'00000000-0000-4000-8000-00000000000'+revision,hash:'a'.repeat(64)});
 return {schema:1,codec:'reader-dom-1',algorithm:'test',chapterId:'chapter-1',createdAt:'2026-11-12',editions:{vi:edition(vi,1),en:edition(en,2)},groups:[]};
}
function query(a:AlignmentArtifact,locale:'vi'|'en',quote:string){const t=a.editions[locale].text,start=t.indexOf(quote);return lookupArtifact(a,{chapterId:a.chapterId,locale,revision:a.editions[locale].revision,start,end:start+quote.length,text:quote});}
const terms=(a:AlignmentArtifact,r:ReturnType<typeof query>)=>r.passages.flatMap(p=>p.highlights.map(s=>a.editions[r.targetLocale].text.slice(s.start,s.end)));
it('pairs actual critique headings without requiring model links',()=>{
 const a=fixture(['Truyện.','Lời bình:','Lời bình của tác giả.'],['Story.','Critique','The author comments.']);
 expect(terms(a,query(a,'en','Critique'))).toEqual(['Lời bình']);
 expect(terms(a,query(a,'vi','Lời bình:'))).toEqual(['Critique']);
});
it('pairs original-title metadata instead of matching it to critique text',()=>{
 const a=fixture(['Lời bình:','Bình luận.','(*) Nguyên văn: Mộc miên thụ truyện.','(1) Chợ Nam Xang: Một địa danh.'],['Critique','A comment.','Notes','(*) Original title: Moc Mien Thu Truyen (The Silk-Cotton Tree).','(1) Nam Xang Market: A place.']);
 expect(terms(a,query(a,'vi','(*) Nguyên văn: Mộc miên thụ truyện.'))).toEqual(['(*) Original title: Moc Mien Thu Truyen (The Silk-Cotton Tree).']);
});
it('matches the original-title value when its metadata prefix was not selected',()=>{
 const a=fixture(['(*) Nguyên văn: Mộc miên thụ truyện.'],['(*) Original title: Moc Mien Thu Truyen (The Silk-Cotton Tree).']);
 expect(terms(a,query(a,'vi','Mộc miên thụ truyện.'))).toEqual(['Moc Mien Thu Truyen']);
 expect(terms(a,query(a,'en','Moc Mien Thu Truyen'))).toEqual(['Mộc miên thụ truyện']);
});
it('pairs note labels by the same note ID even when the model classified notes incorrectly',()=>{
 const a=fixture(['Lời bình:','Bình luận.','(*) Nguyên văn: Truyện.','(6) Dị An: Lý Thanh Chiếu, một thi nhân.','(9) Hàn Dũ là một văn hào.'],['Critique','A comment.','Notes','(*) Original title: Tale.','(6) Yi\'an: Li Qingzhao, a poet.','(9) Han Yu (768–824): A writer.']);
 a.notePairs=alignmentStructure(a,'vi').notes.map(n=>({vi:{start:n.start,end:n.end},en:alignmentStructure(a,'en').notes.find(m=>m.id===n.id)!,score:.96,margin:.1}));
 expect(terms(a,query(a,'vi','Dị An:'))).toEqual(["Yi'an"]);
 expect(terms(a,query(a,'vi','Hàn Dũ'))).toEqual(['Han Yu']);
});
it('does not turn an absent note topic into the word See in a cross-reference',()=>{
 const a=fixture(['Chú thích:','(6) Xem chú thích (4) cùng chuyện.'],['Notes','(6) Zhangtai willow: See note (4) to this same tale.']);
 a.notePairs=[{vi:alignmentStructure(a,'vi').notes[0],en:alignmentStructure(a,'en').notes[0],score:.96,margin:.1}];
 a.groups=[{id:'0',section:'notes',vi:{start:10,end:a.editions.vi.text.length},en:{start:5,end:a.editions.en.text.length},score:.99,margin:.1,links:[{vi:[14,17],en:[9,17],score:1}]}];
 const r=query(a,'en','Zhangtai willow');expect(r.status).toBe('context-only');expect(terms(a,r)).toEqual([]);expect(r.passages[0].target.text).toContain('Xem chú thích (4)');
});
it('shows the complete paired note when an uncorroborated caption has no translated caption',()=>{
 const a=fixture(['Chú thích:','(5) Đời xưa. Có một người.'],['Notes','(8) A person: A tale from long ago.']);
 const vi=alignmentStructure(a,'vi').notes[0],en=alignmentStructure(a,'en').notes[0];
 a.notePairs=[{vi,en,score:.96,margin:.1}];
 a.groups=[{id:'bad-caption',section:'notes',vi:{start:vi.start,end:vi.start+12},en:{start:en.start,end:en.end},score:.95,margin:.1,links:[{vi:[vi.start+4,vi.start+7],en:[en.label!.start,en.label!.end],score:1}]}];
 const r=query(a,'en','A person');expect(r.status).toBe('context-only');expect(terms(a,r)).toEqual([]);expect(r.passages[0].target.text).toContain('Có một người.');
});
it('uses a validated semantic note pair rather than assuming equal note numbers',()=>{
 const a=fixture(['Chú thích:','(9) Hàn Dũ là một văn hào.'],['Notes','(9) Li Jing and Hongfu: Another subject.','(12) Han Yu: A writer.']);
 a.notePairs=[{vi:alignmentStructure(a,'vi').notes[0],en:alignmentStructure(a,'en').notes[1],score:.96,margin:.1}];
 expect(terms(a,query(a,'vi','Hàn Dũ'))).toEqual(['Han Yu']);
});
it('recognizes notes without literal numbering instead of dropping the entire notes section',()=>{
 const a=fixture(['Chú thích:','Tên một nhân vật: Giải thích.','Một địa danh: Giải thích khác.'],['Notes','(1) A person: Explanation.','(2) A place: Another explanation.']);
 expect(alignmentStructure(a,'vi').notes).toHaveLength(2);
});
it('keeps a single-word exclamation as a word lookup instead of promoting it to a sentence',()=>{
 const a=fixture(['Than ôi, cuộc đời ngắn ngủi.'],['Alas! Life is short.']);
 a.groups=[{id:'0',section:'critique',vi:{start:0,end:a.editions.vi.text.length},en:{start:0,end:a.editions.en.text.length},score:.95,margin:.1,links:[{vi:[0,7],en:[0,4],score:.9}]}];
 expect(terms(a,query(a,'en','Alas'))).toEqual(['Than ôi']);
});
it('excludes standalone Roman section markers from a verse answer',()=>{
 const vi='Giai kỳ nhẫn phụ thử lương tiêu',en='Blest with this tryst, how could I let so fine a night slip away?';
 const a=fixture([vi],['II',en]);a.groups=[{id:'0',section:'story',vi:{start:0,end:vi.length},en:{start:0,end:a.editions.en.text.length},score:.95,margin:.1,links:[]}];
 expect(terms(a,query(a,'vi',vi))).toEqual([en]);
});
it('keeps an existing title with a selected name, without adding it when only the name is selected',()=>{
 const a=fixture(['Hạng vương bắt Lưu Bang.'],['Hegemon Xiang captured Liu Bang.']);
 a.groups=[{id:'0',section:'story',vi:{start:0,end:a.editions.vi.text.length},en:{start:0,end:a.editions.en.text.length},score:.95,margin:.1,links:[{vi:[0,4],en:[8,13],score:.95}]}];
 expect(terms(a,query(a,'en','Hegemon Xiang'))).toEqual(['Hạng vương']);
 expect(terms(a,query(a,'en','Xiang'))).toEqual(['Hạng']);
});
it('does not mix an unrelated lower-case phrase into a proper-name result',()=>{
 const a=fixture(['Cổ áp Nha nói chuyện.'],['Gu Yaya was speaking.']);
 a.groups=[{id:'0',section:'story',vi:{start:0,end:a.editions.vi.text.length},en:{start:0,end:a.editions.en.text.length},score:.95,margin:.1,links:[{vi:[0,2],en:[0,2],score:.95},{vi:[3,9],en:[3,7],score:.95},{vi:[10,19],en:[3,7],score:.95}]}];
 expect(terms(a,query(a,'en','Gu Yaya'))).toEqual(['Cổ áp Nha']);
});
it('does not pair different original titles merely because they share a metadata role',()=>{
 const a=fixture(['Lời bình:','Bình luận.','(*) Nguyên văn: Tản Viên từ phán sự lục.'],['Critique','Comment.','Notes','(*) Original title: Dao Thi Nghiep Oan Ky.']);
 const r=query(a,'vi','(*) Nguyên văn: Tản Viên từ phán sự lục.');expect(r.status).toBe('unavailable');expect(terms(a,r)).toEqual([]);
});
it('keeps titles when looking up a Vietnamese named title in reverse',()=>{
 const a=fixture(['Hạng vương bắt Lưu Bang.'],['Hegemon Xiang captured Liu Bang.']);
 a.groups=[{id:'0',section:'story',vi:{start:0,end:a.editions.vi.text.length},en:{start:0,end:a.editions.en.text.length},score:.95,margin:.1,links:[{vi:[0,4],en:[8,13],score:.95}]}];
 expect(terms(a,query(a,'vi','Hạng vương'))).toEqual(['Hegemon Xiang']);
});
it('keeps existing note word links usable before a contextual artifact is available',()=>{
 const a=fixture(['Chú thích:','(1) Nhà.'],['Notes','(1) House.']);
 const vi=a.editions.vi.text.indexOf('Nhà'),en=a.editions.en.text.indexOf('House');
 a.groups=[{id:'legacy',section:'notes',vi:{start:10,end:a.editions.vi.text.length},en:{start:5,end:a.editions.en.text.length},score:.95,margin:.1,links:[{vi:[vi,vi+3],en:[en,en+5],score:.95}]}];
 expect(terms(a,query(a,'vi','Nhà'))).toEqual(['House']);
 a.notePairs=[];expect(query(a,'vi','Nhà').status).toBe('unavailable');
});
it('keeps semantic note scopes when one translated note combines two source notes',()=>{
 const a=fixture(['Chú thích:','(1) Người thứ nhất.','(2) Người thứ hai.'],['Notes','(7) Two people: Combined explanation.']);
 const vi=alignmentStructure(a,'vi').notes,en=alignmentStructure(a,'en').notes;
 a.notePairs=[{vi:{start:vi[0].start,end:vi[1].end},en:en[0],score:.9,margin:.1}];
 for(const source of vi){const request={...source,locale:'vi' as const,chapterId:a.chapterId,revision:1,text:a.editions.vi.text.slice(source.start,source.end)};expect(notePair(a,request)?.baseTargets).toEqual(en);}
});
it('retains both target notes when one source note corresponds to a translated note range',()=>{
 const a=fixture(['Chú thích:','(1) Hai người: Giải thích chung.'],['Notes','(7) The first person.','(8) The second person.']);
 const vi=alignmentStructure(a,'vi').notes,en=alignmentStructure(a,'en').notes;
 a.notePairs=[{vi:vi[0],en:{start:en[0].start,end:en[1].end},score:.9,margin:.1}];
 const source=vi[0],request={...source,locale:'vi' as const,chapterId:a.chapterId,revision:1,text:a.editions.vi.text.slice(source.start,source.end)};
 expect(notePair(a,request)?.baseTargets).toEqual(en);expect(notePair(a,request)?.target).toBeUndefined();
});
function annotated(){
 const a=fixture(['Thổi kèn, dệt chiếu (14) cũng đủ.','Chú thích','(14) Điển cố: nghề hèn hạ.'],['Even flute-players and mat-weavers (14) can succeed.','Notes','(14) Allusion: humble trades.']);
 a.notePairs=alignmentStructure(a,'vi').notes.map(n=>({vi:{start:n.start,end:n.end},en:alignmentStructure(a,'en').notes.find(m=>m.id===n.id)!,score:.9,margin:.2}));
 return a;
}
it('shows the paired note as context for an allusion right before its marker, never as a highlight',()=>{
 const a=annotated(),r=query(a,'vi','dệt chiếu');
 expect(r.status).toBe('context-only');expect(r.passages.at(-1)!.target.text).toContain('Allusion');expect(r.passages.flatMap(p=>p.highlights)).toEqual([]);
 expect(query(a,'en','mat-weavers (14)').passages.at(-1)!.target.text).toContain('Điển cố');
});
it('gives no note context when the selection is not at a marker or the note pair is unconfirmed',()=>{
 const a=annotated();expect(query(a,'vi','cũng đủ').passages.some(p=>/Allusion/.test(p.target.text))).toBe(false);
 a.notePairs=a.notePairs!.map(p=>({...p,score:.3}));
 expect(query(a,'vi','dệt chiếu').passages.some(p=>/Allusion/.test(p.target.text))).toBe(false);
});
it('reads a Sino-Vietnamese syllable under both spellings used by Unihan and by books',()=>{
 expect(spellings('ký')).toContain('kí');expect(spellings('hy')).toContain('hi');expect(spellings('thủy')).toContain('thuỷ');expect(spellings('máy')).toEqual(['máy']);expect(spellings('quý')).toEqual(['quý']);
 expect(viMatchesPinyin(['hạng','vương','từ','ký'],'Xiangwang Ci Ji')).toBe(true);expect(viMatchesPinyin(['thủy'],'shui')).toBe(true);
 expect(viMatchesPinyin(['hạng','vương'],'Xiangwang Ci Ji')).toBe(false);expect(vietnameseReadings('ji').has('ký')).toBe(true);
});
it('pairs an original title written in Sino-Vietnamese with the same title in pinyin, and never answers it with the first numbered note',()=>{
 const a=fixture(['Truyện.','Chú thích:','* Nguyên văn: Hạng vương từ ký.','(1) Hồ Tông Thốc: Người huyện Thổ Thành.'],['Story.','Notes','(*) Original title: Xiangwang Ci Ji.','(1) Ho Tong Thoc: A native of Tho Thanh.']);
 expect(terms(a,query(a,'vi','Hạng vương từ ký'))).toEqual(['Xiangwang Ci Ji']);
 expect(terms(a,query(a,'en','Xiangwang Ci Ji'))).toEqual(['Hạng vương từ ký']);
 // the whole note and a part of it show the paired title note, not the note (1) that follows it
 expect(terms(a,query(a,'vi','* Nguyên văn: Hạng vương từ ký.'))).toEqual(['(*) Original title: Xiangwang Ci Ji.']);
 const part=query(a,'vi','Nguyên văn');expect(part.status).toBe('context-only');expect(part.passages.map(p=>p.target.text)).toEqual(['(*) Original title: Xiangwang Ci Ji.']);
 const back=query(a,'en','Original title');expect(back.passages.map(p=>p.target.text)).toEqual(['* Nguyên văn: Hạng vương từ ký.']);
});
it('answers an original title with no counterpart as unavailable, not with a neighbouring note',()=>{
 const a=fixture(['Truyện.','Chú thích:','* Nguyên văn: Tên lạ.','(1) Hồ: Một.'],['Story.','Notes','(*) Original title: Strange Name.','(1) Ho: One.']);
 for(const quote of ['* Nguyên văn: Tên lạ.','Nguyên văn']){const r=query(a,'vi',quote);expect(r.passages).toEqual([]);expect(r.status).toBe('unavailable');}
});
it('keeps the number of a note whose opening parenthesis is missing',()=>{
 const a=fixture(['Chú thích:','(1) Một: nghĩa một.','2) Hai: nghĩa hai.'],['Notes','(1) One: meaning one.','(2) Two: meaning two.']);
 expect(alignmentStructure(a,'vi').notes.map(n=>n.id)).toEqual(['1','2']);
});
it('pairs a note that carries unnumbered paragraphs after its own with the pair that stops inside it',()=>{
 const a=fixture(['Chú thích:','(1) Một: nghĩa một.','Hai: nghĩa hai.','(2) Ba: nghĩa ba.'],['Notes','(1) One: meaning one.','(2) Three: meaning three.']);
 const vi=alignmentStructure(a,'vi').notes,en=alignmentStructure(a,'en').notes,first=a.editions.vi.text.indexOf('nghĩa một.')+'nghĩa một.'.length;
 expect(vi.map(n=>n.id)).toEqual(['1','2']);expect(first).toBeLessThan(vi[0].end);
 a.notePairs=[{vi:{start:vi[0].start,end:first},en:en[0],score:.9,margin:.2},{vi:vi[1],en:en[1],score:.9,margin:.2}];
 const look=(start:number,end:number)=>lookupArtifact(a,{chapterId:a.chapterId,locale:'vi',revision:1,start,end,text:a.editions.vi.text.slice(start,end)}).passages.map(p=>p.target.text);
 expect(look(vi[0].start,vi[0].end)).toEqual([a.editions.en.text.slice(en[0].start,en[0].end)]);
 expect(look(vi[1].start,vi[1].end)).toEqual([a.editions.en.text.slice(en[1].start,en[1].end)]);
});
it('gives a note held by a pair of several notes the note of its number, and a surplus note of that pair to the note of its number, where the editions number their notes alike',()=>{
 const count=7,nums=Array.from({length:count},(_,i)=>i+1);
 const make=(pairs:[number[],number[]][],swapped=false)=>{
  const viName=(i:number)=>swapped&&i===3?'Tây Thi':swapped&&i===4?'Tiểu Man':`Từ ${i}`,enName=(i:number)=>swapped&&i===3?'Xiaoman':swapped&&i===4?'Xi Shi':`Word ${i}`;
  const a=fixture(['Chú thích:',...nums.map(i=>`(${i}) ${viName(i)}: nghĩa ${i}.`)],['Notes',...nums.map(i=>`(${i}) ${enName(i)}: meaning ${i}.`)]);
  const vi=alignmentStructure(a,'vi').notes,en=alignmentStructure(a,'en').notes,span=(n:{start:number,end:number}[],ix:number[])=>({start:n[ix[0]].start,end:n[ix[ix.length-1]].end});
  a.notePairs=pairs.map(([x,y])=>({vi:span(vi,x),en:span(en,y),score:.9,margin:.2}));
  const look=(i:number,l:'vi'|'en'='vi')=>{const n=(l==='vi'?vi:en)[i],t=a.editions[l].text;return lookupArtifact(a,{chapterId:a.chapterId,locale:l,revision:a.editions[l].revision,start:n.start,end:n.end,text:t.slice(n.start,n.end)}).passages.map(p=>p.target.text);};
  return {look,en:(i:number)=>a.editions.en.text.slice(en[i].start,en[i].end),vi:(i:number)=>a.editions.vi.text.slice(vi[i].start,vi[i].end)};
 };
 // notes 3 and 4 are one pair in both editions, 4 of Vietnamese is not in any pair but English 4 is held by the pair of 3 against 3 and 4
 const a=make([[[0],[0]],[[1],[1]],[[2],[2,3]],[[4],[4]],[[5],[5]],[[6],[6]]]);
 expect(a.look(2)).toEqual([a.en(2)]);expect(a.look(3)).toEqual([a.en(3)]);expect(a.look(3,'en')).toEqual([a.vi(3)]);
 // both sides of a pair hold notes 3 and 4
 const b=make([[[0],[0]],[[1],[1]],[[2,3],[2,3]],[[4],[4]],[[5],[5]],[[6],[6]]]);
 expect(b.look(2)).toEqual([b.en(2)]);expect(b.look(3)).toEqual([b.en(3)]);expect(b.look(3,'en')).toEqual([b.vi(3)]);
 // the editions order the two notes of the pair differently (Tây Thi and Tiểu Man against Xiaoman and Xi Shi): the name, not the number, decides
 const c=make([[[0],[0]],[[1],[1]],[[2,3],[2,3]],[[4],[4]],[[5],[5]],[[6],[6]]],true);
 expect(c.look(2)).toEqual([c.en(3)]);expect(c.look(3)).toEqual([c.en(2)]);expect(c.look(2,'en')).toEqual([c.vi(3)]);expect(c.look(3,'en')).toEqual([c.vi(2)]);
});
it('pairs a note no pair holds with the note of the same number that no pair holds either, only where the editions number their notes alike',()=>{
 const make=(pairs:[number,number][])=>{
  const a=fixture(['Chú thích:','(1) Một: nghĩa một.','(2) Hai: nghĩa hai.','(3) Ba: nghĩa ba.'],['Notes','(1) One: meaning one.','(2) Two: meaning two.','(3) Three: meaning three.']);
  const vi=alignmentStructure(a,'vi').notes,en=alignmentStructure(a,'en').notes;
  a.notePairs=pairs.map(([x,y])=>({vi:vi[x],en:en[y],score:.9,margin:.2}));
  const look=(i:number)=>lookupArtifact(a,{chapterId:a.chapterId,locale:'vi',revision:1,start:vi[i].start,end:vi[i].end,text:a.editions.vi.text.slice(vi[i].start,vi[i].end)}).passages.map(p=>p.target.text);
  return {look,en:(i:number)=>a.editions.en.text.slice(en[i].start,en[i].end)};
 };
 // notes 1 and 3 are paired with the same numbers, note 2 of each edition is left over: they are the same note
 const alike=make([[0,0],[2,2]]);expect(alike.look(1)).toEqual([alike.en(1)]);
 // the numbers do not agree (English 2 goes with Vietnamese 3): nothing is invented for the left-over note
 const shifted=make([[0,0],[2,1]]);expect(shifted.look(1).join('')).not.toContain('meaning two');
});
it('resolves Ch 5 Jiang / Khuong / Te Khuong via split note headwords and Sino-Vietnamese gaps without hitting Giang Nam',()=>{
 const vi=['Nền nếp trâm anh như Tống Tử, Tề Khương(7), chúng em đâu dám. Đường về Giang Nam xa xôi.','Chú thích:','(7) Tống Tử, Tề Khương: lấy ý từ Kinh thi. Họ Khương và họ Tử là hai họ dòng dõi.'];
 const en=['The place must go to a Zi of Song or a Jiang of Qi (7), we would never presume. Far in Jiangnan.','Notes','(7) A Zi of Song or a Jiang of Qi: Drawn from the Book of Odes. The Jiang of Qi and the Zi of Song were two noble clans.'];
 const a=fixture(vi,en);
 const vNotes=alignmentStructure(a,'vi').notes,eNotes=alignmentStructure(a,'en').notes;
 a.algorithm='labse-poetry-mbert-3';
 a.notePairs=[{vi:vNotes[0],en:eNotes[0],score:.68,margin:.09}];
 const vStory=a.editions.vi.text,eStory=a.editions.en.text;
 const vNoteBodyStart=vStory.indexOf('Họ Khương'),vNoteEnd=vNotes[0].end;
 const eNoteBodyStart=eStory.indexOf('The Jiang of Qi'),eNoteEnd=eNotes[0].end;
 a.groups=[
  {id:'story',section:'story',score:.8,margin:.5,vi:{start:0,end:vi[0].length},en:{start:0,end:en[0].length},
   links:[{vi:[vStory.indexOf('Tống'),vStory.indexOf('Tống')+4],en:[eStory.indexOf('Song'),eStory.indexOf('Song')+4],score:.98},{vi:[vStory.indexOf('Khương')+2,vStory.indexOf('Khương')+6],en:[eStory.indexOf('Qi'),eStory.indexOf('Qi')+2],score:1}]},
  {id:'notebody',section:'notes',score:.62,margin:.22,vi:{start:vNoteBodyStart,end:vNoteEnd},en:{start:eNoteBodyStart,end:eNoteEnd},
   links:[{vi:[vStory.indexOf('Họ Khương')+5,vStory.indexOf('Họ Khương')+9],en:[eNoteBodyStart+13,eNoteBodyStart+15],score:1},{vi:[vStory.indexOf('họ Tử')+3,vStory.indexOf('họ Tử')+5],en:[eNoteBodyStart+27,eNoteBodyStart+29],score:1}]},
 ];
 expect(viMatchesPinyin(['khương'],'Jiang')).toBe(true);
 expect(viMatchesPinyin(['tề','khương'],'Qi Jiang')).toBe(true);
 expect(viMatchesPinyin(['dị','an'],"Yi'an")).toBe(true);
 expect(viMatchesPinyin(['hy','chi'],'Xizhi')).toBe(true);
 expect(viMatchesPinyin(['điền','hoành'],'Tian Heng')).toBe(true);
 expect(viMatchesPinyin(['tăng','nhụ'],'Sengru')).toBe(true);
 expect(viMatchesPinyin(['xương','lê'],'Changli')).toBe(true);
 expect(viMatchesPinyin(['thái','hòa'],'Taihe')).toBe(true);
 expect(viMatchesPinyin(['mộc','thạnh'],'Mu Sheng')).toBe(true);
 expect(viMatchesPinyin(['yên','kinh'],'Yanjing')).toBe(true);
 // In story: Tề Khương & Tống Tử resolve via note (7) rather than partial wrong word links (Qi/Song)
 expect(terms(a,query(a,'vi','Tề Khương'))).toEqual(['Jiang of Qi']);
 expect(terms(a,query(a,'vi','Tống Tử'))).toEqual(['Zi of Song']);
 // Homophone guard in story: unlinked single "Jiang" must NOT mis-highlight "Giang" in "Giang Nam"
 const jiangAt=eStory.indexOf('Jiang');
 const jiangStory=lookupArtifact(a,{chapterId:a.chapterId,locale:'en',revision:2,start:jiangAt,end:jiangAt+5,text:'Jiang'});
 expect(terms(a,jiangStory)).toEqual([]);
 // In note body: "Họ Khương ... The Jiang of Qi" fixes wrong "ương <-> Qi" to "Jiang", and "en Jiang" highlights "Khương", while "en Qi" does not steal "Khương".
 const khuongNoteAt=vStory.indexOf('Khương',vNoteBodyStart);
 const khuongNote=lookupArtifact(a,{chapterId:a.chapterId,locale:'vi',revision:1,start:khuongNoteAt,end:khuongNoteAt+6,text:'Khương'});
 expect(terms(a,khuongNote)).toEqual(['Jiang']);
 const jiangNoteAt=eStory.indexOf('Jiang',eNoteBodyStart);
 const jiangNote=lookupArtifact(a,{chapterId:a.chapterId,locale:'en',revision:2,start:jiangNoteAt,end:jiangNoteAt+5,text:'Jiang'});
 expect(terms(a,jiangNote)).toEqual(['Khương']);
 const qiNoteAt=eStory.indexOf('Qi',eNoteBodyStart);
 const qiNote=lookupArtifact(a,{chapterId:a.chapterId,locale:'en',revision:2,start:qiNoteAt,end:qiNoteAt+2,text:'Qi'});
 expect(terms(a,qiNote)).toEqual([]);
 // Swapped-order list note headword: "Dương Thành, Hạ Sái" against "Xiacai and Yangcheng" pairs each item to its actual counterpart, never swapped!
 const swap=fixture(['Dương Thành, Hạ Sái(28) đều là đất cũ.','Chú thích:','(28) Dương Thành, Hạ Sái: hai ấp nước Sở.'],['Xiacai and Yangcheng (28) were old lands.','Notes','(28) Xiacai and Yangcheng: two towns in Chu.']);
 swap.notePairs=[{vi:alignmentStructure(swap,'vi').notes[0],en:alignmentStructure(swap,'en').notes[0],score:.9,margin:.2}];
 swap.groups=[{id:'0',section:'story',score:.9,margin:.2,vi:{start:0,end:swap.editions.vi.breaks![0]},en:{start:0,end:swap.editions.en.breaks![0]},links:[]}];
 expect(terms(swap,query(swap,'vi','Dương Thành'))).toEqual(['Yangcheng']);
 expect(terms(swap,query(swap,'vi','Hạ Sái'))).toEqual(['Xiacai']);
});
it('keeps Lord/Master titles when included in selection without adding them to standalone names',()=>{
 const a=fixture(['Ấy là ông Tô Hiến Thành và Vương tiên sinh.'],['Those are Lord To Hien Thanh and Master Vuong.']);
 const v=a.editions.vi.text,e=a.editions.en.text;
 a.groups=[{id:'0',section:'story',score:.95,margin:.1,vi:{start:0,end:v.length},en:{start:0,end:e.length},
  links:[{vi:[v.indexOf('Tô'),v.indexOf('Thành')+5],en:[e.indexOf('To'),e.indexOf('Thanh')+5],score:.95},{vi:[v.indexOf('Vương'),v.indexOf('Vương')+5],en:[e.indexOf('Vuong'),e.indexOf('Vuong')+5],score:.95}]}];
 expect(terms(a,query(a,'en','Lord To Hien Thanh'))).toEqual(['ông Tô Hiến Thành']);
 expect(terms(a,query(a,'en','To Hien Thanh'))).toEqual(['Tô Hiến Thành']);
 expect(terms(a,query(a,'en','Master Vuong'))).toEqual(['Vương tiên sinh']);
 expect(terms(a,query(a,'en','Vuong'))).toEqual(['Vương']);
});
