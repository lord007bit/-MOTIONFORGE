"""Recompute from the 55 graded production/engineering rows, not typed totals.
Decision, feasibility-gate and prototype rows are reported separately, not sold as shipped requirements.
This is a reproducible implementer self-audit, not independent release sign-off.
"""
import math, collections, csv, hashlib, json, pathlib, re, sys
root = pathlib.Path(__file__).resolve().parents[1]
path = root / 'docs/audit/STAGE3_REQUIREMENTS_SNAPSHOT.md'
text = path.read_text()
weights = {'A':1, 'B':.7, 'C':.35, 'D':.1, '—':0}
rows=[]
for line in text.splitlines():
    cells=[x.strip() for x in line.strip('|').split('|')]
    if not cells or not re.fullmatch(r'[ASR]-\d+[a-z]?',cells[0]): continue
    status_index=next(i for i,c in enumerate(cells) if c in ('`complete`','`partial`','`absent`','`blocked`','`deferred-by-decision`'))
    status=cells[status_index].strip('`');grade=cells[status_index-1].strip('*')
    assert grade in weights,(cells[0],grade)
    # Engineering policies are enforced by operation, not additional UI controls.
    # Absent capabilities and the missing in-app font licence/embedding view are not reachable.
    reachable=None if cells[0].startswith('R-') else status not in ('absent','blocked','deferred-by-decision') and cells[0]!='S-4a'
    high=status not in ('complete','deferred-by-decision') and any(c in ('**High**','**Critical**') for c in cells[status_index+1:status_index+3])
    rows.append(dict(id=cells[0],requirement=cells[1],status=status,grade=grade,ui_reachable=reachable,open_high=high))
assert len(rows)==55 and len({r['id'] for r in rows})==55
counts=collections.Counter(r['status'] for r in rows);grades=collections.Counter(r['grade'] for r in rows)
ui=[r for r in rows if r['ui_reachable'] is not None]
# All seven Stage 3 Highs have explicit fix/decision evidence; S-6 remains an unapproved broader High gap.
defects=list(csv.DictReader((root/'docs/audit/STAGE3_DEFECT_ROWS.csv').open()))
high=[r['id'] for r in defects if r['severity'] in ('High','Critical') and r['status']=='open']
assert set(high) == {r['id'] for r in rows if r['open_high']}
silent=sum(r['status']=='open' and r['silent_omission']=='true' for r in defects)
terms={
 'requirements':25*(counts['complete']+.5*counts['partial'])/len(rows),
 'evidence':25*math.fsum(weights[r['grade']] for r in rows)/len(rows),
 'reachability':20*sum(r['ui_reachable'] for r in ui)/len(ui),
 'defect_density':max(0,15-3*len(high)),
 'silent_failure_freedom':max(0,15-7.5*silent),
}
visual_rows=json.loads((root/'docs/audit/STAGE3_VISUAL_ROWS.json').read_text())
visual={
 'rendered_output':30*sum(r['pixel_verified'] for r in visual_rows['layer_kinds'])/len(visual_rows['layer_kinds']),
 'composition':5*sum(r['verified'] for r in visual_rows['composition_families']),
 'colour':20 if visual_rows['colour']['mutation_checked'] else 10,
 'degradation':15 if visual_rows['degradation']['verified'] else 0,
 'accessibility':10*max(0,1-sum(r['failures'] for r in visual_rows['contrast'])/10),
}
result=dict(method='55 unique A/S/R rows; G/P/OQ/flags excluded from production scoring',source_sha256=hashlib.sha256(text.encode()).hexdigest(),counts=dict(counts),grades=dict(grades),ui_denominator=len(ui),ui_reachable=sum(r['ui_reachable'] for r in ui),open_high=high,functional_terms=terms,functional_total=math.fsum(terms.values()),visual_terms=visual,visual_total=math.fsum(visual.values()),rows=rows,defect_rows=defects,visual_rows=visual_rows)
out=root/'docs/audit/CORRECTION_STAGE_3_SCORECARD.json'
encoded=json.dumps(result,indent=2,ensure_ascii=False)+'\n'
if '--check' in sys.argv:
    assert out.read_text()==encoded,'scorecard stale; rerun this script'
else: out.write_text(encoded)
print(json.dumps({k:v for k,v in result.items() if k not in ('rows','defect_rows','visual_rows')},indent=2))
