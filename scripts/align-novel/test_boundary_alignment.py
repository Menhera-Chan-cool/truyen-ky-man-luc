import unittest
import numpy as np
from context_alignment import join_units
from test_prose_alignment import unit


def vec(*values):
    return np.array(list(values)+[0.]*(6-len(values)),dtype=float)


class BoundaryRepairTests(unittest.TestCase):
    def build(self,vi,en,cuts,breaks=None,gap=' '):
        def units(texts):
            at=0;result=[]
            for t in texts:result.append(unit(t,at));at+=len(t)+len(gap)
            return result
        u={'vi':units(vi),'en':units(en)}
        text={l:gap.join(t) for l,t in [('vi',vi),('en',en)]}
        item={'editions':{l:{'text':text[l],'breaks':(breaks or {}).get(l,[])} for l in u}}
        groups=[{'section':'story','score':.7,'margin':.2,'primary':{'vi':True,'en':True},'viInput':join_units(u['vi'][a:b]),'enInput':join_units(u['en'][c:d])} for (a,b),(c,d) in cuts]
        return item,groups

    def repair(self,item,groups,vectors):
        from prose_alignment import repair_boundaries
        return repair_boundaries(item,groups,lambda texts:np.stack([vectors.get(t,vec()) for t in texts]))

    VECTORS={'a1,':vec(1),'X1,':vec(1),'a2, b1.':vec(0,1),'X2. Y.':vec(0,1),'a1, a2,':vec(0,0,1),'b1.':vec(0,0,0,1)}

    def test_moves_a_unit_to_the_neighbour_group_that_pairs_it_better(self):
        item,groups=self.build(['a1,','a2,','b1.'],['X1,','X2.','Y.'],[((0,2),(0,1)),((2,3),(1,3))])
        result=self.repair(item,groups,self.VECTORS)
        sizes=[(len(g['viInput']['parts']),len(g['enInput']['parts'])) for g in result]
        self.assertEqual(sizes,[(1,1),(2,2)])
        self.assertGreaterEqual(result[0]['score'],.99)

    def test_keeps_a_cut_that_is_nearly_as_good(self):
        vectors={**self.VECTORS,'a1, a2,':vec(.99,0,.14),'b1.':vec(0,.99,0,.14)}
        item,groups=self.build(['a1,','a2,','b1.'],['X1,','X2.','Y.'],[((0,2),(0,1)),((2,3),(1,3))])
        self.assertEqual([len(g['viInput']['parts']) for g in self.repair(item,groups,vectors)],[2,1])

    def test_never_crosses_a_missing_unit_a_paragraph_break_or_poetry(self):
        cuts=[((0,2),(0,1)),((2,3),(1,3))]
        item,groups=self.build(['a1,','a2,','b1.'],['X1,','X2.','Y.'],cuts)
        # a skipped unit between the groups
        item['editions']['vi']['text']=item['editions']['vi']['text'].replace('a2, b1.','a2, zzz b1.')
        groups[1]['viInput']['parts'][0]['start']+=4;groups[1]['viInput']['parts'][0]['end']+=4
        self.assertEqual([len(g['viInput']['parts']) for g in self.repair(item,groups,self.VECTORS)],[2,1])
        item,groups=self.build(['a1,','a2,','b1.'],['X1,','X2.','Y.'],cuts,breaks={'en':[7]})
        self.assertEqual([len(g['viInput']['parts']) for g in self.repair(item,groups,self.VECTORS)],[2,1])
        item,groups=self.build(['a1,','a2,','b1.'],['X1,','X2.','Y.'],cuts)
        groups[0]['tracks']={}
        self.assertEqual([len(g['viInput']['parts']) for g in self.repair(item,groups,self.VECTORS)],[2,1])


class OrphanAdoptionTests(unittest.TestCase):
    def build(self,vi,en,cuts,gap=' '):
        def units(texts):
            at=0;result=[]
            for t in texts:result.append(unit(t,at));at+=len(t)+len(gap)
            return result
        u={'vi':units(vi),'en':units(en)}
        text={l:gap.join(t) for l,t in [('vi',vi),('en',en)]}
        item={'editions':{l:{'text':text[l],'breaks':[]} for l in u}}
        groups=[{'section':'story','score':.7,'margin':.2,'primary':{'vi':True,'en':True},'viInput':join_units([u['vi'][i] for i in a]),'enInput':join_units([u['en'][i] for i in b])} for a,b in cuts]
        return item,groups

    def adopt(self,item,groups,vectors):
        from prose_alignment import adopt_orphans
        return adopt_orphans(item,groups,lambda texts:np.stack([vectors.get(t,vec()) for t in texts]))

    def test_a_skipped_unit_joins_the_group_it_completes(self):
        # "orphan," was skipped between the two groups and belongs with the second one.
        vectors={'v2.':vec(0,1),'X2.':vec(1),'orphan, v2.':vec(1)}
        item,groups=self.build(['v1.','orphan,','v2.'],['X1.','X2.'],[([0],[0]),([2],[1])])
        vectors.update({'v1.':vec(0,0,1),'X1.':vec(0,0,1)})
        result=self.adopt(item,groups,vectors)
        self.assertEqual([len(g['viInput']['parts']) for g in result],[1,2])
        self.assertEqual(result[1]['viInput']['parts'][0]['start'],len('v1. '))

    def test_a_skipped_unit_stays_out_when_it_does_not_help_or_leaves_the_paragraph(self):
        vectors={'v1.':vec(0,0,1),'X1.':vec(0,0,1),'v2.':vec(1),'X2.':vec(1),'orphan, v2.':vec(.99,.14)}
        item,groups=self.build(['v1.','orphan,','v2.'],['X1.','X2.'],[([0],[0]),([2],[1])])
        self.assertEqual([len(g['viInput']['parts']) for g in self.adopt(item,groups,vectors)],[1,1])
        item,groups=self.build(['v1.','orphan,','v2.'],['X1.','X2.'],[([0],[0]),([2],[1])])
        item['editions']['vi']['breaks']=[len('v1. orphan, ')-1]
        vectors={'v1.':vec(0,0,1),'X1.':vec(0,0,1),'v2.':vec(0,1),'X2.':vec(1),'orphan, v2.':vec(1)}
        self.assertEqual([len(g['viInput']['parts']) for g in self.adopt(item,groups,vectors)],[1,1])

    def test_three_skipped_units_join_the_group_they_complete(self):
        # three clauses were skipped after "v1."; with them the group matches its counterpart, without them it does not
        vectors={'v1.':vec(0,0,1),'X1.':vec(0,0,1),'v2.':vec(0,1),'X2.':vec(1),'o1, o2, o3, v2.':vec(1)}
        item,groups=self.build(['v1.','o1,','o2,','o3,','v2.'],['X1.','X2.'],[([0],[0]),([4],[1])])
        result=self.adopt(item,groups,vectors)
        self.assertEqual([len(g['viInput']['parts']) for g in result],[1,4])


class OrphanPlacementTests(unittest.TestCase):
    def build(self,vi,en,cuts,breaks=None):
        def units(texts):
            at=0;result=[]
            for t in texts:result.append(unit(t,at));at+=len(t)+1
            return result
        u={'vi':units(vi),'en':units(en)}
        item={'editions':{l:{'text':' '.join(t),'breaks':(breaks or {}).get(l,[])} for l,t in [('vi',vi),('en',en)]}}
        groups=[{'section':'story','score':.7,'margin':.2,'primary':{'vi':True,'en':True},'viInput':join_units([u['vi'][i] for i in a]),'enInput':join_units([u['en'][i] for i in b])} for a,b in cuts]
        return item,groups

    def place(self,item,groups,vectors):
        from prose_alignment import place_orphans
        return place_orphans(item,groups,lambda texts:np.stack([vectors.get(t,vec()) for t in texts]))

    def test_a_skipped_unit_joins_the_group_that_holds_its_counterpart_near_the_shared_edge(self):
        # EN "o" was skipped; its Vietnamese counterpart "a3" sits at the end of the first group (a long group dilutes it).
        item,groups=self.build(['a1.','a2.','a3.','b1.'],['X1.','o.','Y1.'],[([0,1,2],[0]),([3],[2])])
        result=self.place(item,groups,{'a3.':vec(1),'o.':vec(1),'b1.':vec(0,1),'a1.':vec(0,0,1),'a2.':vec(0,0,0,1)})
        self.assertEqual([(len(g['viInput']['parts']),len(g['enInput']['parts'])) for g in result],[(3,2),(1,1)])

    def test_a_skipped_unit_stays_out_without_a_clear_lead_or_across_a_paragraph_break(self):
        item,groups=self.build(['a1.','a2.','a3.','b1.'],['X1.','o.','Y1.'],[([0,1,2],[0]),([3],[2])])
        tied={'a3.':vec(1),'b1.':vec(.99,.14),'o.':vec(1)}
        self.assertEqual([len(g['enInput']['parts']) for g in self.place(item,groups,tied)],[1,1])
        item,groups=self.build(['a1.','a2.','a3.','b1.'],['X1.','o.','Y1.'],[([0,1,2],[0]),([3],[2])],breaks={'en':[len('X1. ')]})
        self.assertEqual([len(g['enInput']['parts']) for g in self.place(item,groups,{'a3.':vec(1),'o.':vec(1),'b1.':vec(0,1)})],[1,1])

    def test_a_skipped_unit_after_a_paragraph_break_joins_the_group_it_touches_on_evidence(self):
        item,groups=self.build(['a1.','a2.','a3.','b1.'],['X1.','o.','Y1.'],[([0,1,2],[0]),([3],[2])],breaks={'en':[len('X1. ')]})
        near=self.place(item,groups,{'a3.':vec(1),'o.':vec(0,1),'b1.':vec(0,1)})
        self.assertEqual([len(g['enInput']['parts']) for g in near],[1,2])
        far=self.place(item,groups,{'a3.':vec(1),'o.':vec(0,0,1),'b1.':vec(0,1)})
        self.assertEqual([len(g['enInput']['parts']) for g in far],[1,1])

    def test_a_gap_skipped_in_both_editions_becomes_its_own_group(self):
        item,groups=self.build(['a1.','ov.','b1.'],['X1.','oe.','Y1.'],[([0],[0]),([2],[2])])
        vectors={'ov.':vec(0,0,1),'oe.':vec(0,0,1),'a1.':vec(1),'X1.':vec(1),'b1.':vec(0,1),'Y1.':vec(0,1)}
        result=self.place(item,groups,vectors)
        self.assertEqual(len(result),3);self.assertGreaterEqual(result[-1]['score'],.99)
        self.assertEqual(self.place(item,groups,{**vectors,'oe.':vec(0,0,0,1)}).__len__(),2)

    def test_splits_a_merged_neighbour_group_to_pair_a_trailing_paragraph_orphan_and_rescues_track_bounded_gaps(self):
        from prose_alignment import rescue_paragraph_orphans
        # Case A: group 0 absorbed two VI paragraphs ('p1.','t1,','t2.') while EN split ('P1.' / break / 'T1,','T2.')
        vi=['p1.','t1,','t2.','next.'];en=['P1.','T1,','T2.','Next.']
        item,groups=self.build(vi,en,[([0,1,2],[0]),([3],[3])],breaks={'en':[len('P1. ')]})
        # Also test joint orphan next to a tracks poem: reuse Case B by adding a track right after Next.
        vecs={
            'p1. t1, t2.':vec(.72,.28),'P1.':vec(1),'p1.':vec(1),
            't1, t2.':vec(0,1),'T1, T2.':vec(0,1),
            'next.':vec(0,0,1),'Next.':vec(0,0,1),
        }
        res=rescue_paragraph_orphans(item,groups,lambda ts:np.stack([vecs.get(t,vec()) for t in ts]))
        self.assertEqual(len(res),3)
        self.assertEqual([g['viInput']['text'].strip() for g in res],['p1.','next.','t1,\nt2.'])
        # Joint gap next to a tracks boundary across line breaks
        vi2=['a.','o1,','o2,','o3,','poem.'];en2=['A.','O1,','O2,','O3,','Poem.']
        item2,groups2=self.build(vi2,en2,[([0],[0]),([4],[4])],breaks={'en':[len('A. O1, ')]})
        groups2[1]['tracks']={'vi':{'id':'p0'},'en':{'id':'p0'}}
        vecs2={'a.':vec(1),'A.':vec(1),'o1, o2, o3,':vec(0,1),'O1, O2, O3,':vec(0,1),'poem.':vec(0,0,1),'Poem.':vec(0,0,1)}
        res2=rescue_paragraph_orphans(item2,groups2,lambda ts:np.stack([vecs2.get(t,vec()) for t in ts]))
        self.assertEqual(len(res2),3)
        self.assertEqual(res2[-1]['enInput']['text'].strip(),'O1,\nO2,\nO3,')
