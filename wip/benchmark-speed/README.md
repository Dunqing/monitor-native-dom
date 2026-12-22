# Benchmark speed exploration (December 2026)

Where the Benchmark workflow's minutes go, and how reliable cheaper designs would be. Not for merging.

- `rounds.csv`: every warmup (round 0) and timed round's wall time in full runs #30, #31, #32, #34, #36, #37 and #38, from their report artifacts, with each job's CPU.
- `breakdown.py`: job-minutes by project, side and phase, from the job logs.
- `rel.py`, `power.py`: run-to-run spread of raw seconds, ratios and paired A/A.
- `opt.py`: n8n with fewer rounds, without a warmup, or with a subset of its parts.
- `sched.py`: estimated minutes and wall-clock per option, 20 jobs at once, in random start order. `order.py`: the real start order.
- `head2head.py`: raw and ratio changes #32 to #34 against paired experiment #35, which measured the same two commits.

The scripts read `d/` in the current folder: the jobs API's JSON (`jobs-<run id>-<page>.json`), `logs/<job id>.log`, artifacts unpacked in `art/<run id>/<artifact>/`, and the feed's `results.json`.
