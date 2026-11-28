import argparse,json,os,pathlib

if __name__ == '__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--cache',required=True);parser.add_argument('--with-rerank',action='store_true');args=parser.parse_args()
    os.environ['HF_HOME']=str(pathlib.Path(args.cache).resolve())
    os.environ['HF_HUB_DISABLE_TELEMETRY']='1'
    from huggingface_hub import snapshot_download
    models=json.loads(pathlib.Path(__file__).with_name('models.json').read_text())
    for name,model in models.items():
        if name=='rerank' and not args.with_rerank:continue
        print('Downloading pinned '+name+' model',flush=True)
        path=snapshot_download(model['id'],revision=model['revision'],allow_patterns=['config.json','model.safetensors','tokenizer.json','tokenizer_config.json','special_tokens_map.json','vocab.txt','sentencepiece.bpe.model','2_Dense/config.json','2_Dense/model.safetensors'])
        print(json.dumps({'model':name,'path':path}),flush=True)
