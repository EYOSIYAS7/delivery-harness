cd /home/eyosiyas/Documents/week2/harness
RUN=$1
node -e "
const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('workdir/harness.db',{readOnly:true});
for (const r of db.prepare('select order_id, state, stage, substr(note,1,400) as note from orders where run_id=?').all('$RUN')) console.log(r.order_id, r.state, r.stage, '|', r.note)"
for f in ledger/contract-check-shop-*.jsonl; do python3 - $f $RUN <<'PY'
import json,sys
for l in open(sys.argv[1]):
    d=json.loads(l)
    if d['run_id']==sys.argv[2]: print(' ',d['stage'],d['outcome'],d['model'],d['tokens'],'$%.4f'%d['cost_usd'],d['cost_kind'],str(d['duration_ms']//1000)+'s',d['note'][:160])
PY
done
