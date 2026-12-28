# Run Lab helper

Small local server that lets the RCA Run Board app start SREGym runs on **your** laptop.

```bash
bash ~/rca-run-board/helper/start_helper.sh
```

First start asks your name and prints a **key**. In the app: Settings → Run Lab helper → paste the key.

* Listens on `127.0.0.1:8765` only; accepts requests only from the app's page and only with your key.
* Only the actions in `actions.json` can run. One job at a time per laptop; extra clicks queue.
* After a run, `collect_runs.py` appends your record to `runs/<name>.jsonl` and pushes it.
* Key and settings live in `~/.rca-helper/` (never committed).
