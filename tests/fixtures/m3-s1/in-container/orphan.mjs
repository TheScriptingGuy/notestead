// Orphan maker for the M3-S1 reaping check (docs/test-plans/M3-S1.md, ac2-init). Run with `podman exec`: it spawns a
// detached child that lives `childMs` (argv[2], default 300) and exits at once itself, so the child is re-parented to
// the container's PID 1. It prints `ORPHAN <pid>`. Whether the child is reaped after it exits (gone from /proc) or stays
// a zombie (state Z) depends only on PID 1.
import { spawn } from 'node:child_process';

const childMs = Number(process.argv[2] ?? 300);
const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${childMs})`], { detached: true, stdio: 'ignore' });
child.unref();
process.stdout.write(`ORPHAN ${child.pid}\n`);
