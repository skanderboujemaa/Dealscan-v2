#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo 'Disposable GitHub runner required'; exit 2; }
: "${PG_CONTAINER:?}"
[[ -f reports/x241/finish.log ]] || { echo 'Initial benchmark must complete first'; exit 1; }
mkdir -p reports/x31-benchmark
# 0024.1 SQL is unchanged; compare two repetitions of identical code in one job.
cp reports/x241/{wall,latency,finish}.log reports/x31-benchmark/
{ uname -a; nproc; free -m; df -T .; docker exec "$PG_CONTAINER" psql -X -U postgres -d dealscan_turbo -c 'show fsync' -c 'show synchronous_commit' -c 'show full_page_writes' -c 'select * from pg_stat_wal'; } > reports/x31-benchmark/environment.log
# Only the disposable benchmark database created by the preceding step is removed.
docker exec "$PG_CONTAINER" dropdb -U postgres dealscan_turbo
mv reports/x241 reports/x31-benchmark/run1
trap 'if [[ -d reports/x241 ]]; then mv reports/x241 reports/x31-benchmark/run2; fi; cp -a reports/x31-benchmark/run1 reports/x241' EXIT
bash work/scripts/x1-turbo/validate.sh 2>&1 | tee reports/x31-benchmark/repeat.log
python3 - <<'PY' | tee reports/x31-benchmark/comparison.log
import pathlib,re
for name,p in [('run1',pathlib.Path('reports/x31-benchmark/run1')),('run2',pathlib.Path('reports/x241'))]:
    n=int(re.search(r'QUEUE_ONLY_WALL_SECONDS=(\d+)',(p/'wall.log').read_text())[1]); assert n>0
    print(name, 'wall_seconds=',n,'tasks_per_second=',round(10000/n,2));print((p/'latency.log').read_text())
print('Identical code and protocol; descriptive comparison only, no production throughput claim.')
PY
