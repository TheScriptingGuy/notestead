// Health observer for the M3-S2 contract suite (docs/test-plans/M3-S2.md, M3-AC19, M3-AC20). It runs in a Node fixture
// container on the backend network, like any peer of the headless service, and polls the supervisor's /healthz and
// /status alternately, one request every `intervalMs` (so each path every 2 × intervalMs).
// argv[2] = base URL (http://<headless>:8090), argv[3] = intervalMs (default 50). One JSON line per answer on stdout:
//   {"n","t","path","ms","status","body"} or {"n","t","path","ms","error"}; t is Date.now() when the request was sent
//   (the host clock, shared by all containers), ms how long the answer took. A request that takes over 2 s is an error.
const base = process.argv[2];
const intervalMs = Number(process.argv[3] ?? '50');
const paths = ['/healthz', '/status'];

let n = 0;
for (;;) {
	const path = paths[n % paths.length];
	n++;
	const t = Date.now();
	try {
		const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(2_000) });
		const body = (await res.text()).slice(0, 1_000);
		process.stdout.write(`${JSON.stringify({ n, t, path, ms: Date.now() - t, status: res.status, body })}\n`);
	} catch (error) {
		process.stdout.write(`${JSON.stringify({ n, t, path, ms: Date.now() - t, error: error.cause?.code ?? error.name })}\n`);
	}
	await new Promise(resolve => setTimeout(resolve, intervalMs));
}
