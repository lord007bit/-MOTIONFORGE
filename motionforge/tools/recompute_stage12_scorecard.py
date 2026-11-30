"""Current row-derived implementer scores; scores never override acceptance gates."""
import math, collections,hashlib,json,pathlib,re,sys
root=pathlib.Path(__file__).resolve().parents[1]
p=root/'docs/audit/REQUIREMENTS_TRACEABILITY_MATRIX.md'; text=p.read_text(); rows=[]
weights={'A':1,'B':.7,'C':.35,'D':.1,'—':0}
for line in text.splitlines():
 c=[v.strip() for v in line.strip('|').split('|')]
 if not c or not re.fullmatch(r'[ASR]-\d+[a-z]?',c[0]):continue
 i=next(i for i,v in enumerate(c) if v in ('`complete`','`partial`','`absent`','`blocked`','`deferred-by-decision`'))
 status=c[i].strip('`');grade=c[i-1].strip('*');assert grade in weights
 reachable=None if c[0].startswith('R-') else status not in ('absent','blocked','deferred-by-decision') and c[0] not in ('S-4a','S-22')
 rows.append(dict(id=c[0],requirement=c[1],status=status,grade=grade,ui_reachable=reachable,notes=c[-1],ledger_row=line))
assert len(rows)==55 and len(set(r['id'] for r in rows))==55
counts=collections.Counter(r['status'] for r in rows);grades=collections.Counter(r['grade'] for r in rows);ui=[r for r in rows if r['ui_reachable'] is not None]
# Scope deferrals are not implementations. S-6 remains absent above but is approved-out-of-release.
# Incomplete accessibility validation remains a gate blocker; it is not invented as a confirmed defect count.
defects=[{'id':'S-6','severity':'High','status':'owner-delegated-deferred','silent_omission':False,'evidence':'ADR-0010'}, {'id':'S12-A11Y','severity':'validation-gap','status':'open','silent_omission':False,'evidence':'ACCESSIBILITY_REVIEW.md'}, {'id':'S12-V1','severity':'unresolved-cause','status':'owner-deferred-monitor','silent_omission':False,'evidence':'ADR-0012; owner accepts monitored risk, cause unknown, not fixed'}]
high=[d['id'] for d in defects if d['status']=='open' and d['severity'] in ('High','Critical')];silent=sum(d['status']=='open' and d['silent_omission'] for d in defects)
terms={'requirements':25*(counts['complete']+.5*counts['partial'])/55,'evidence':25*math.fsum(weights[r['grade']] for r in rows)/55,'reachability':20*sum(r['ui_reachable'] for r in ui)/len(ui),'defect_density':max(0,15-3*len(high)),'silent_failure_freedom':max(0,15-7.5*silent)}
v=json.loads((root/'docs/audit/STAGE3_VISUAL_ROWS.json').read_text())
vt={'rendered_output':30*sum(r['pixel_verified'] for r in v['layer_kinds'])/len(v['layer_kinds']),'composition':5*sum(r['verified'] for r in v['composition_families']),'colour':20 if v['colour']['mutation_checked'] else 10,'degradation':15 if v['degradation']['verified'] else 0,'contrast':10*max(0,1-sum(r['failures'] for r in v['contrast'])/10)}
result=dict(method='55 unique current A/S/R rows; prototypes, decisions and prerequisites excluded; partial=0.5; evidence A/B/C/D=1/.7/.35/.1. Visual formula retained, contrast term explicitly not full accessibility.',source_sha256=hashlib.sha256(text.encode()).hexdigest(),counts=dict(counts),grades=dict(grades),ui_denominator=len(ui),ui_reachable=sum(r['ui_reachable'] for r in ui),open_confirmed_high=high,functional_terms=terms,functional_total=math.fsum(terms.values()),visual_terms=vt,visual_total=math.fsum(vt.values()),visual_rows=v,defect_rows=defects,rows=rows,status='Fresh bounded implementer audit; NOT release acceptance',stage12_acceptance=False,stage13_started=False)
p=root/'docs/stage12/STAGE12_SCORECARD.json';encoded=json.dumps(result,indent=2,ensure_ascii=False)+'\n'
if '--check' in sys.argv:assert p.read_text()==encoded,'Stage 12 scorecard stale'
else:p.write_text(encoded)
print(json.dumps({k:result[k] for k in ['counts','grades','ui_denominator','ui_reachable','functional_terms','functional_total','visual_terms','visual_total']},indent=2))
