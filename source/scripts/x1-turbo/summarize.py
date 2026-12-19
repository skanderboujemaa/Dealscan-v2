import csv, pathlib, sys, math
p=pathlib.Path(sys.argv[1]); rows=[]
for i in range(1,11):
    with (p/f"drain-{i}.csv").open() as f:
        batch=list(csv.DictReader(f))
    assert len(batch)==1000 and [int(r["n"]) for r in batch]==list(range(1,1001)), f"bad samples batch {i}"
    rows.extend(batch)
for key in ("claim_ms","finish_ms"):
    values=sorted(float(r[key]) for r in rows)
    assert all(math.isfinite(v) and v>=0 for v in values)
    q=lambda x:values[math.ceil(len(values)*x)-1]
    print(f"{key}: n={len(values)} p50={q(.5):.3f} p95={q(.95):.3f} p99={q(.99):.3f} max={values[-1]:.3f}")
print("PASS: 10000 complete samples; SQL timings exclude commit/network; wall time measured separately")
