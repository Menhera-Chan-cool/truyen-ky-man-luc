import copy,unittest
import numpy as np
from context_alignment import join_units

def unit(text,start):
    size=len(text.encode('utf-16-le'))//2
    return {'text':text,'start':start,'end':start+size,'starts':list(range(start,start+size)),'ends':list(range(start+1,start+size+1)),'section':'story'}

class ProseParentTests(unittest.TestCase):
    def fixture(self):
        units={l:[unit(l+' first,',0),unit(l+' second.',10)] for l in ['vi','en']}
        item={'editions':{l:{'text':l+' first, '+l+' second.','breaks':[]} for l in units},'structures':{l:{} for l in units}}
        contexts=[{'section':'story','score':.49,'margin':-.03,'primary':{'vi':True,'en':True},'viInput':join_units(units['vi']),'enInput':join_units(units['en'])}]
        return item,contexts,units

    def test_reencodes_complete_parent_before_realigning_words(self):
        from prose_alignment import repair_prose_groups
        item,contexts,units=self.fixture();before=copy.deepcopy(item);seen=[]
        def encode(texts):
            seen.extend(texts);return np.array([[1.,0.] for _ in texts])
        result=repair_prose_groups(item,contexts,units,encode)
        self.assertGreater(result[0]['score'],.9)
        self.assertTrue(all('first,' in text and 'second.' in text for text in seen))
        self.assertEqual(result[0]['viInput']['parts'],contexts[0]['viInput']['parts'])
        self.assertEqual(item,before)

    def test_keeps_poetry_and_its_word_context_unchanged(self):
        from prose_alignment import repair_prose_groups
        item,contexts,units=self.fixture();contexts[0]['tracks']={'vi':{},'en':{}}
        self.assertEqual(repair_prose_groups(item,contexts,units,lambda _:self.fail('Must not encode poetry')),contexts)

    def test_abstains_when_the_parent_pair_has_no_semantic_support(self):
        from prose_alignment import repair_prose_groups
        item,contexts,units=self.fixture()
        def encode(texts):return np.array([[1.,0.] if text.startswith('vi') else [0.,1.] for text in texts])
        self.assertEqual(repair_prose_groups(item,contexts,units,encode),contexts)

    def test_does_not_rewrite_already_supported_prose(self):
        from prose_alignment import repair_prose_groups
        item,contexts,units=self.fixture();contexts[0].update(score=.9,margin=.1)
        self.assertEqual(repair_prose_groups(item,contexts,units,lambda _:self.fail('Must not encode sound groups')),contexts)

    def test_does_not_merge_a_prose_parent_containing_protected_poetry(self):
        from prose_alignment import repair_prose_groups
        item,contexts,units=self.fixture();item['structures']['en']['poems']=[{'start':10,'end':20}]
        self.assertEqual(repair_prose_groups(item,contexts,units,lambda _:self.fail('Must respect poem boundaries')),contexts)

    def test_repeated_parent_candidates_do_not_supply_false_confidence(self):
        from prose_alignment import repair_prose_groups
        item,contexts,units=self.fixture();old=copy.deepcopy(contexts[0])
        text=item['editions']['vi']['text'];offset=len(text)+1
        extra=[unit('vi first,',offset),unit('vi second.',offset+10)]
        units['vi']+=extra;item['editions']['vi']={'text':text+'\n'+text,'breaks':[offset]}
        contexts.append({**old,'viInput':join_units(extra)})
        self.assertEqual(repair_prose_groups(item,contexts,units,lambda ts:np.array([[1.,0.] for _ in ts])),contexts)

    def test_repairs_a_narration_boundary_without_losing_either_dialogue_clause(self):
        from prose_alignment import repair_prose_groups
        units={'vi':[unit('vi narrator.',0),unit('vi first,',13),unit('vi second.',23)],
               'en':[unit('en narrator:',0),unit('saying:',13),unit('en first.',21),unit('en second.',31)]}
        item={'editions':{'vi':{'text':'vi narrator.\nvi first, vi second.','breaks':[13]},'en':{'text':'en narrator: saying:\nen first. en second.','breaks':[21]}},'structures':{'vi':{},'en':{}}}
        contexts=[]
        for left,right,score in [([0],[0],.9),([1],[1,2],.49),([2],[3],.6)]:
            contexts.append({'section':'story','score':score,'margin':-.03 if score<.5 else .1,'primary':{'vi':True,'en':True},'viInput':join_units([units['vi'][i] for i in left]),'enInput':join_units([units['en'][i] for i in right])})
        def encode(texts):return np.array([[1.,0.] if 'narrator' in text else [0.,1.] for text in texts])
        result=repair_prose_groups(item,contexts,units,encode)
        self.assertEqual(len(result),2)
        for l in units:self.assertEqual({(p['start'],p['end']) for g in result for p in g[l+'Input']['parts']},{(u['start'],u['end']) for u in units[l]})
        dialogue=next(g for g in result if 'first,' in g['viInput']['text'])
        self.assertIn('en first.',dialogue['enInput']['text']);self.assertIn('en second.',dialogue['enInput']['text'])
        self.assertNotIn('saying:',dialogue['enInput']['text'])

    def test_shared_retrieval_does_not_jump_across_multiple_ordered_pairs_to_steal_claimed_unit(self):
        from context_alignment import _pairs
        # vi[0] matches en[5] well too, but vi[1..3] <-> en[2..4] sit strictly between vi[0] and vi[4] <-> en[5]
        vecs={
            'v0':np.array([1.,0,0,0,0,0]),'e5':np.array([1.,0,0,0,0,0]),
            'v4':np.array([.95,.31,0,0,0,0]),
            'v1':np.array([0,0,1.,0,0,0]),'e2':np.array([0,0,1.,0,0,0]),
            'v2':np.array([0,0,0,1.,0,0]),'e3':np.array([0,0,0,1.,0,0]),
            'v3':np.array([0,0,0,0,1.,0]),'e4':np.array([0,0,0,0,1.,0]),
            'e0':np.array([0,0,0,0,0,1.]),'e1':np.array([0,0,0,0,0,.5]),
        }
        left=np.stack([vecs[f'v{i}'] for i in range(5)])
        right=np.stack([vecs[f'e{i}'] for i in range(6)])
        pairs=_pairs(left,right,.35,True,ordered=True)
        self.assertFalse(any(p['vi']==[0] and p['en']==[5] for p in pairs))

    def test_adopts_orphaned_sub_clause_strictly_inside_one_prose_unit_but_not_outside_units(self):
        from prose_alignment import adopt_orphans
        vi='Quân giặc vây chặt, không có quân ứng viện.'
        en='The enemy closed in, cut off and without reinforcements.'
        units={'vi':[unit(vi,0)],'en':[unit(en,0)]}
        item={'editions':{'vi':{'text':vi,'breaks':[]},'en':{'text':en,'breaks':[]}},'structures':{'vi':{},'en':{}}}
        en_head=unit('The enemy closed in,',0)
        contexts=[{'section':'story','score':.65,'margin':.1,'primary':{'vi':True,'en':True},'viInput':join_units(units['vi']),'enInput':join_units([en_head])}]
        def encode(texts):
            return np.array([[1.,0.] if ('without reinforcements' in t or 'ứng viện' in t) else [.7,.714] for t in texts])
        result=adopt_orphans(item,contexts,encode,units=units,section='story')
        self.assertIn('without reinforcements.',result[0]['enInput']['text'])
        # A gap that lies outside every unit of the section (e.g. a poem or different section) must stay untouched.
        other_units={'vi':[unit(vi,0)],'en':[en_head]}
        untouched=adopt_orphans(item,contexts,lambda _:self.fail('Must not adopt gap outside section units'),units=other_units,section='story')
        self.assertEqual(untouched,contexts)

    def test_adopts_end_of_paragraph_orphan_even_when_next_group_starts_new_paragraph(self):
        from prose_alignment import adopt_orphans
        vi='Nàng ra bến sông ngửa mặt lên trời than rằng:\nĐoạn sau.'
        en='She went to the river, looked up and lamented:\nNext paragraph.'
        vi_u=[unit('Nàng ra bến sông ngửa mặt lên trời than rằng:',0),unit('Đoạn sau.',47)]
        en_u=[unit('She went to the river,',0),unit('looked up and lamented:',23),unit('Next paragraph.',47)]
        item={'editions':{'vi':{'text':vi,'breaks':[46]},'en':{'text':en,'breaks':[46]}},'structures':{'vi':{},'en':{}}}
        contexts=[
            {'section':'story','score':.68,'margin':.2,'primary':{'vi':True,'en':True},'viInput':join_units([vi_u[0]]),'enInput':join_units([en_u[0]])},
            {'section':'story','score':.85,'margin':.4,'primary':{'vi':True,'en':True},'viInput':join_units([vi_u[1]]),'enInput':join_units([en_u[2]])},
        ]
        def encode(texts):
            out=[]
            for t in texts:
                if 'Next' in t or 'Đoạn' in t:out.append([0.,1.])
                elif 'lamented' in t or 'than rằng' in t:out.append([1.,0.])
                else:out.append([.72,.694])
            return np.array(out)
        result=adopt_orphans(item,contexts,encode,units={'vi':vi_u,'en':en_u},section='story')
        self.assertIn('looked up and lamented:',result[0]['enInput']['text'])
        self.assertNotIn('Next paragraph.',result[0]['enInput']['text'])

    def test_mid_sentence_continuation_uses_lower_gain_threshold_than_separate_sentence(self):
        from prose_alignment import adopt_orphans
        vi='Quân giặc vây chặt, không có quân ứng viện.'
        en_mid='The enemy closed in, without reinforcements.'
        en_end='The enemy closed in. Without reinforcements.'
        def run(en_text,head_text,tail_text):
            vi_u=[unit(vi,0)]
            en_u=[unit(head_text,0),unit(tail_text,len(head_text)+1)]
            item={'editions':{'vi':{'text':vi,'breaks':[]},'en':{'text':en_text,'breaks':[]}},'structures':{'vi':{},'en':{}}}
            contexts=[{'section':'story','score':.7,'margin':.1,'primary':{'vi':True,'en':True},'viInput':join_units(vi_u),'enInput':join_units([en_u[0]])}]
            def encode(texts):
                # base dot = 0.70, grown dot = 0.72 -> gain +0.02 (between ORPHAN_CONT_GAIN 0.012 and ORPHAN_GAIN 0.04)
                return np.array([[1.,0.] if 'ứng viện' in t else ([.72,.694] if 'reinforcements' in t else [.70,.714]) for t in texts])
            return adopt_orphans(item,contexts,encode,units={'vi':vi_u,'en':en_u},section='story')[0]['enInput']['text']
        self.assertIn('without reinforcements.',run(en_mid,'The enemy closed in,','without reinforcements.'))
        self.assertNotIn('Without reinforcements.',run(en_end,'The enemy closed in.','Without reinforcements.'))
