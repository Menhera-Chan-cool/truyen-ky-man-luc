import argparse,datetime,gc,json,os,pathlib,sys,time
import numpy as np
from alignment import softmax_links,reader_span,vietnamese_word_spans
from context_alignment import align_contexts,add_caption_aliases,split_reader_units,mask_references,slice16,u16
from prose_alignment import add_phrase_pairs
from book_glossary import build_glossary,apply_glossary,merge_book_names
import regex

ALGORITHM='labse-poetry-mbert-3'

def labse_encode(texts,tokenizer,model,dense,batch_size=4,device='cpu',sort_by_len=False):
    import torch
    if not texts:return np.empty((0,dense['linear.weight'].shape[0]),dtype=np.float32)
    order=sorted(range(len(texts)),key=lambda i:len(texts[i])) if sort_by_len else list(range(len(texts)))
    ordered=[texts[i] for i in order] if sort_by_len else texts
    # Overflow windows retain every token, including long notes, without adding an E5 query prefix.
    encoded=tokenizer(ordered,padding=True,return_tensors='pt',truncation=True,max_length=256,
                      return_overflowing_tokens=True,stride=32)
    owners=encoded.pop('overflow_to_sample_mapping').tolist();vectors=[[] for _ in texts]
    if encoded['input_ids'].shape[1]>256:raise ValueError('LaBSE window exceeds 256 tokens')
    with torch.inference_mode():
        for at in range(0,len(owners),batch_size):
            batch={key:value[at:at+batch_size] for key,value in encoded.items()}
            last=batch['attention_mask'].any(dim=0).nonzero()
            width=int(last[-1,0])+1 if len(last) else 1
            batch={key:value[:,:width] for key,value in batch.items()}
            if device!='cpu':batch={key:value.to(device,non_blocking=True) for key,value in batch.items()}
            cls=model(**batch).last_hidden_state[:,0]
            if cls.dtype!=dense['linear.weight'].dtype:cls=cls.to(dense['linear.weight'].dtype)
            projected=torch.tanh(torch.nn.functional.linear(cls,dense['linear.weight'],dense['linear.bias']))
            projected=torch.nn.functional.normalize(projected,p=2,dim=1).cpu().numpy()
            for owner,vector in zip(owners[at:at+batch_size],projected):vectors[order[owner]].append(vector)
    if any(not value for value in vectors):raise ValueError('LaBSE silently dropped an input')
    result=np.stack([np.mean(value,axis=0) for value in vectors])
    return result/np.maximum(np.linalg.norm(result,axis=1,keepdims=True),1e-9)

def batch_token_vectors(texts,tokenizer,model,batch_size=4,device='cpu',sort_by_len=False):
    import torch
    if not texts:return {}
    order=sorted(range(len(texts)),key=lambda i:len(texts[i])) if sort_by_len else list(range(len(texts)))
    encoded=tokenizer([texts[i] for i in order] if sort_by_len else texts,return_offsets_mapping=True,
                      return_overflowing_tokens=True,stride=48,max_length=512,truncation=True,padding=True,return_tensors='pt')
    offsets=encoded.pop('offset_mapping');owners=encoded.pop('overflow_to_sample_mapping').tolist();per_text=[{} for _ in texts]
    with torch.inference_mode():
        for at in range(0,len(owners),batch_size):
            batch={key:value[at:at+batch_size] for key,value in encoded.items()}
            last=batch['attention_mask'].any(dim=0).nonzero()
            width=int(last[-1,0])+1 if len(last) else 1
            batch={key:value[:,:width] for key,value in batch.items()}
            if device!='cpu':batch={key:value.to(device,non_blocking=True) for key,value in batch.items()}
            hidden=model(**batch,output_hidden_states=True).hidden_states[8].float().cpu().numpy()
            for owner,row,spans in zip(owners[at:at+batch_size],hidden,offsets[at:at+batch_size,:width].tolist()):
                target=per_text[order[owner]]
                for vector,(a,b) in zip(row,spans):
                    if a==b:continue
                    target.setdefault((a,b),[]).append(vector)
    return {text:[(a,b,np.mean(value,axis=0)) for (a,b),value in sorted(vectors.items())] for text,vectors in zip(texts,per_text)}

def align_words(contexts,token_vectors):
    groups=[]
    for index,original in enumerate(contexts):
        group=dict(original);vi,en=group.pop('viInput'),group.pop('enInput')
        a,b=token_vectors(mask_references(vi['text'])),token_vectors(mask_references(en['text']));links=[]
        if a and b:
            scores=np.stack([value[2] for value in a])@np.stack([value[2] for value in b]).T
            candidates=softmax_links(scores)
            for i in range(len(a)):
                for _,j,score in sorted((v for v in candidates if v[0]==i),key=lambda v:v[2],reverse=True)[:3]:
                    left=reader_span(vi,a[i][0],a[i][1]);right=reader_span(en,b[j][0],b[j][1])
                    if left[0]>=left[1] or right[0]>=right[1]:continue
                    if any(not any(p['start']<=value[0] and value[1]<=p['end'] for p in unit['parts'])
                           for value,unit in [(left,vi),(right,en)]):continue
                    links.append({'vi':left,'en':right,'score':round(score,5)})
        groups.append({**group,'id':str(index),'vi':{'start':vi['starts'][0],'end':vi['ends'][-1]},
                       'en':{'start':en['starts'][0],'end':en['ends'][-1]},'parts':{'vi':vi['parts'],'en':en['parts']},'links':links})
    return groups

def english_words(edition):
    text=edition['text'];cuts=sorted(set([0,*edition.get('breaks',[]),u16(text)]));result=[]
    for a,b in zip(cuts,cuts[1:]):
        block=slice16(text,a,b)
        for m in regex.finditer(r"[\p{L}\p{M}\p{N}]+(?:['’\-][\p{L}\p{M}\p{N}]+)*",block):
            result.append({'start':a+u16(block[:m.start()]),'end':a+u16(block[:m.end()])})
    return result

def _groups_needing_links(groups):
    return [g for g in groups if g.get('section') in ('story','critique') and 'tracks' not in g and g.get('kind')!='lexical' and not g.get('links')]


def _word_spans_for_artifact(artifact):
    editions=artifact['editions']
    for l in ('vi','en'):
        if editions[l].get('words'):continue
        text=editions[l]['text'];cuts=sorted(set([0,*editions[l].get('breaks',[]),u16(text)]));spans=[]
        for a,b in zip(cuts,cuts[1:]):
            block=slice16(text,a,b)
            for m in regex.finditer(r"[\p{L}\p{M}\p{N}]+(?:['’\-][\p{L}\p{M}\p{N}]+)*",block):
                spans.append({'start':a+u16(block[:m.start()]),'end':a+u16(block[:m.end()])})
        editions[l]['words']=spans
    return editions


def _fill_artifact_links(source,output,models,batch_s2,device,model_dtype,use_rerank=False):
    import torch
    from transformers import AutoTokenizer,AutoModel
    tokenizer=model=None
    files=sorted(source.glob('chapter-*.json'))
    need_ids_by_file={}
    filled_by_file={}
    # Stream one chapter at a time to keep host RAM low and avoid Windows pagefile exhaustion.
    for file in files:
        artifact=json.loads(file.read_text(encoding='utf-8'))
        need=_groups_needing_links(artifact.get('groups',[]))
        need_ids={g['id'] for g in need}
        need_ids_by_file[file.name]=need_ids
        filled_by_file[file.name]=len(need)
        if need:
            if model is None:
                spec=models['word']
                tokenizer=AutoTokenizer.from_pretrained(spec['id'],revision=spec['revision'],local_files_only=True,trust_remote_code=False)
                model=AutoModel.from_pretrained(spec['id'],revision=spec['revision'],local_files_only=True,trust_remote_code=False,
                                                use_safetensors=True,attn_implementation='sdpa',dtype=model_dtype,low_cpu_mem_usage=True).eval().to(device)
                if device=='cuda':
                    with torch.inference_mode():
                        warm={'input_ids':torch.ones((8,64),dtype=torch.long,device=device),'attention_mask':torch.ones((8,64),dtype=torch.long,device=device)}
                        model(**warm,output_hidden_states=True)
                    torch.cuda.synchronize()
            editions=_word_spans_for_artifact(artifact)
            def to_input(g,side):
                parts=g.get('parts',{}).get(side) or [g[side]]
                texts=[];starts=[];ends=[]
                for k,p in enumerate(parts):
                    if k:texts.append('\n');starts.append(p['start']);ends.append(p['start'])
                    seg=slice16(editions[side]['text'],p['start'],p['end'])
                    texts.append(seg);starts.extend(range(p['start'],p['end']));ends.extend(range(p['start']+1,p['end']+1))
                return {'text':''.join(texts),'starts':starts,'ends':ends,'parts':parts}
            temp=[{**g,'viInput':to_input(g,'vi'),'enInput':to_input(g,'en')} for g in need]
            unique_texts=list(dict.fromkeys(mask_references(g[k]['text']) for g in temp for k in ('viInput','enInput')))
            tv_cache=batch_token_vectors(unique_texts,tokenizer,model,batch_size=batch_s2,device=device,sort_by_len=(device=='cuda'))
            linked=align_words(temp,tv_cache.__getitem__);del tv_cache
            # align_words renumbers each group's id to its position in temp, so map back via original need order.
            by_id={orig['id']:res['links'] for orig,res in zip(need,linked)}
            for g in artifact['groups']:
                if g['id'] in by_id:g['links']=by_id[g['id']]
        destination=output/file.name;temporary=destination.with_suffix('.tmp')
        temporary.write_text(json.dumps(artifact,ensure_ascii=False,separators=(',',':')),encoding='utf-8');temporary.replace(destination)
        del artifact
    if model is not None:
        del tokenizer,model;gc.collect()
        if device=='cuda':torch.cuda.empty_cache()
    if use_rerank:
        from rerank_alignment import load_reranker,add_reranked_phrase_pairs
        rerank_fn,cleanup_rerank=load_reranker(models['rerank'],device=device,model_dtype=model_dtype,local_files_only=True,batch_size=batch_s2)
        for file in files:
            destination=output/file.name
            artifact=json.loads(destination.read_text(encoding='utf-8'))
            need_ids=need_ids_by_file.get(file.name,set())
            t_groups=[g for g in artifact.get('groups',[]) if g.get('id') in need_ids or str(g.get('id','')).startswith('v3-') or any(c.get('score',0)>=0.89 for c in (g.get('clausePairs') or []))]
            if t_groups:
                add_reranked_phrase_pairs(t_groups,rerank_fn,artifact['editions'])
                temporary=destination.with_suffix('.tmp')
                temporary.write_text(json.dumps(artifact,ensure_ascii=False,separators=(',',':')),encoding='utf-8');temporary.replace(destination)
            del artifact;gc.collect()
        cleanup_rerank();del rerank_fn,cleanup_rerank;gc.collect()
    for file in files:
        print(json.dumps({'chapter':file.stem,'filledGroups':filled_by_file.get(file.name,0)}),flush=True)


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    parser=argparse.ArgumentParser();parser.add_argument('--cache',required=True);parser.add_argument('--input',required=True)
    parser.add_argument('--output',required=True);parser.add_argument('--threads',type=int,default=2)
    parser.add_argument('--device',choices=['auto','cuda','cpu'],default='auto')
    parser.add_argument('--dtype',choices=['auto','fp16','f32'],default='auto')
    parser.add_argument('--rerank',choices=['off','auto','on'],default='off')
    parser.add_argument('--fill-links',action='store_true')
    args=parser.parse_args()
    if not 1<=args.threads<=4:raise ValueError('Use 1–4 isolated CPU threads')
    cache=pathlib.Path(args.cache).resolve();source=pathlib.Path(args.input).resolve();output=pathlib.Path(args.output).resolve()
    if source==output:raise ValueError('Keep artifact output separate from source snapshots')
    os.environ.update(HF_HOME=str(cache),HF_HUB_DISABLE_TELEMETRY='1',
                      TOKENIZERS_PARALLELISM='false' if args.device=='cpu' else 'true',
                      HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1')
    os.environ.setdefault('TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL','1')
    global torch
    import torch
    from transformers import AutoTokenizer,AutoModel
    from huggingface_hub import hf_hub_download
    from safetensors.torch import load_file
    has_cuda=torch.cuda.is_available()
    if args.device=='cuda' and not has_cuda:raise RuntimeError('CUDA/ROCm GPU requested but torch.cuda.is_available() is False')
    device='cuda' if (args.device=='cuda' or (args.device=='auto' and has_cuda)) else 'cpu'
    use_fp16=(args.dtype=='fp16') or (args.dtype=='auto' and device=='cuda')
    if use_fp16 and device=='cpu':raise ValueError('--dtype fp16 requires CUDA/ROCm GPU (--device cuda)')
    torch.set_num_threads(args.threads)
    if device=='cuda':
        torch.backends.cuda.matmul.allow_tf32=use_fp16
        torch.set_float32_matmul_precision('high' if use_fp16 else 'highest')
    model_dtype=torch.float16 if use_fp16 else torch.float32
    batch_s1=256 if device=='cuda' else 4
    batch_s2=128 if device=='cuda' else 4
    models=json.loads(pathlib.Path(__file__).with_name('models.json').read_text(encoding='utf-8'))
    if models['sentence']['id']!='sentence-transformers/LaBSE' or models['sentence'].get('pooling')!='cls-dense-tanh-normalize':
        raise ValueError('The pinned LaBSE CLS/Dense/Tanh/Normalize recipe is required')
    def load(name,with_hidden=False):
        spec=models[name]
        tokenizer=AutoTokenizer.from_pretrained(spec['id'],revision=spec['revision'],local_files_only=True,trust_remote_code=False)
        model=AutoModel.from_pretrained(spec['id'],revision=spec['revision'],local_files_only=True,trust_remote_code=False,
                                        use_safetensors=True,attn_implementation='sdpa',dtype=model_dtype).eval().to(device)
        if device=='cuda':
            with torch.inference_mode():
                warm={'input_ids':torch.ones((8,64),dtype=torch.long,device=device),'attention_mask':torch.ones((8,64),dtype=torch.long,device=device)}
                model(**warm,output_hidden_states=with_hidden)
            torch.cuda.synchronize()
        return tokenizer,model
    output.mkdir(parents=True,exist_ok=True);started=time.perf_counter()
    use_rerank=False
    if args.rerank!='off':
        from huggingface_hub import try_to_load_from_cache
        spec_r=models.get('rerank')
        cached=bool(spec_r and try_to_load_from_cache(spec_r['id'],'config.json',revision=spec_r['revision']))
        use_rerank=(args.rerank=='on') or (args.rerank=='auto' and cached and device=='cuda')
        if args.rerank=='on' and not cached:
            raise FileNotFoundError(f"Pinned rerank model not found in cache: {spec_r}")
    if args.fill_links:
        _fill_artifact_links(source,output,models,batch_s2,device,model_dtype,use_rerank=use_rerank);return
    inputs=[json.loads(file.read_text(encoding='utf-8')) for file in sorted(source.glob('*.input.json'))]
    print(json.dumps({'pid':os.getpid(),'threads':args.threads,'device':device,'dtype':'fp16' if use_fp16 else 'f32','rerank':use_rerank,'algorithm':ALGORITHM,'chapters':len(inputs)}),flush=True)
    if not inputs:
        return
    tokenizer,model=load('sentence')
    dense={k:v.to(device=device,dtype=torch.float32) for k,v in load_file(hf_hub_download(models['sentence']['id'],'2_Dense/model.safetensors',
                                   revision=models['sentence']['revision'],local_files_only=True)).items()}
    memo={}
    def encode(texts):
        missing=list(dict.fromkeys(text for text in texts if text not in memo))
        if missing:
            for text,vector in zip(missing,labse_encode(missing,tokenizer,model,dense,batch_size=batch_s1,device=device,sort_by_len=(device=='cuda'))):
                memo[text]=vector
        return np.stack([memo[text] for text in texts])
    for item in inputs:
        item['contexts'],item['notePairs']=align_contexts(item,encode)
        # Words are fixed here so phrase pairs and the artifact use the same spans.
        item['words']={'vi':vietnamese_word_spans(split_reader_units(item['editions']['vi']['sentences'],item['editions']['vi'].get('breaks',[]))),'en':english_words(item['editions']['en'])}
        add_phrase_pairs(item['contexts'],encode,{l:{**item['editions'][l],'words':item['words'][l]} for l in ['vi','en']})
        print(json.dumps({'chapter':item['chapterId'],'sentenceGroups':len(item['contexts']),'notePairs':len(item['notePairs']),
                          'seconds':round(time.perf_counter()-started,2)}),flush=True)
    del encode,memo,dense,model,tokenizer;gc.collect()
    if device=='cuda':torch.cuda.empty_cache()
    if use_rerank:
        from rerank_alignment import load_reranker,rerank_orphan_gaps,rerank_weak_clusters,add_reranked_clause_pairs
        rerank_fn,cleanup_rerank=load_reranker(models['rerank'],device=device,model_dtype=model_dtype,local_files_only=True,batch_size=batch_s2)
        for item in inputs:
            item['contexts']=rerank_orphan_gaps(item,item['contexts'],rerank_fn)
            item['contexts']=rerank_weak_clusters(item,item['contexts'],rerank_fn)
            add_reranked_clause_pairs(item['contexts'],rerank_fn,item['editions'])
        cleanup_rerank();del rerank_fn,cleanup_rerank;gc.collect()
        print(json.dumps({'stage':'rerank_l2ab','seconds':round(time.perf_counter()-started,2)}),flush=True)
    tokenizer,model=load('word',with_hidden=True)
    built=[]
    for item in inputs:
        unique_texts=list(dict.fromkeys(mask_references(g[k]['text']) for g in item['contexts'] for k in ('viInput','enInput')))
        tv_cache=batch_token_vectors(unique_texts,tokenizer,model,batch_size=batch_s2,device=device,sort_by_len=(device=='cuda'))
        groups=align_words(item['contexts'],tv_cache.__getitem__);del tv_cache
        artifact={'schema':1,'codec':item['editions']['vi']['codec'],'algorithm':ALGORITHM,'models':models,
                  'chapterId':item['chapterId'],'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  'editions':{l:{k:v for k,v in edition.items() if k!='sentences'} for l,edition in item['editions'].items()},
                  'groups':groups,'refinementVersion':1,'notePairs':item['notePairs'],'poems':item.get('poemPairs',[]),
                  'poetryScopes':{l:[scope for p in item['structures'][l].get('poems',[]) for scope in ([{'start':p['start'],'end':p['end']}]+([p['title']] if p.get('title') else []))] for l in ['vi','en']}}
        artifact['editions']['vi']['words']=item['words']['vi']
        artifact['editions']['en']['words']=item['words']['en']
        glossary=build_glossary(artifact,item['structures'])
        aliases=add_caption_aliases(artifact,item['structures'])
        built.append((item,artifact,glossary,aliases))
    if model is not None:
        del tokenizer,model;gc.collect()
        if device=='cuda':torch.cuda.empty_cache()
    if use_rerank:
        from rerank_alignment import load_reranker,add_reranked_phrase_pairs
        rerank_fn,cleanup_rerank=load_reranker(models['rerank'],device=device,model_dtype=model_dtype,local_files_only=True,batch_size=batch_s2)
        for item,artifact,_,_ in built:
            add_reranked_phrase_pairs(artifact['groups'],rerank_fn,artifact['editions'])
            print(json.dumps({'chapter':artifact['chapterId'],'stage':'rerank_l2c','seconds':round(time.perf_counter()-started,2)}),flush=True)
        cleanup_rerank();del rerank_fn,cleanup_rerank;gc.collect()
        print(json.dumps({'stage':'rerank_l2c_done','seconds':round(time.perf_counter()-started,2)}),flush=True)
    # Names seen once per chapter may add up across the chapters of this run; a single-chapter run promotes nothing.
    promoted=merge_book_names([glossary for _,_,glossary,_ in built])
    versions={glossary['chapterId']:glossary['sourceVersions'] for _,_,glossary,_ in built}
    for item,artifact,glossary,aliases in built:
        glossary['accepted']+=promoted.get(glossary['chapterId'],[])
        glossary['stats']['accepted']=len(glossary['accepted'])
        applied=apply_glossary(artifact,glossary,versions)
        artifact['glossary']={'schema':1,'sourceVersions':glossary['sourceVersions'],**glossary['stats'],**applied}
        (output/(item['chapterId']+'.glossary.json')).write_text(json.dumps(glossary,ensure_ascii=False,separators=(',',':')),encoding='utf-8')
        destination=output/(item['chapterId']+'.json');temporary=destination.with_suffix('.tmp')
        temporary.write_text(json.dumps(artifact,ensure_ascii=False,separators=(',',':')),encoding='utf-8');temporary.replace(destination)
        print(json.dumps({'chapter':item['chapterId'],'completed':True,'groups':len(artifact['groups']),**aliases,
                          'glossary':artifact['glossary'],'secondsTotal':round(time.perf_counter()-started,2)}),flush=True)

if __name__=='__main__':main()
