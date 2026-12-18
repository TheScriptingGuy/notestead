// When a restarted headless service counts as ready (docs/test-plans/CI-M2-S2-x64-arm64.md, finding F). Ready is the
// supervisor's own /healthz: 200 with the body state "ready" and a lastSync strictly after the restart. Since ADR-0003 A6
// (M3-S2, M3-AC19) /healthz is service health: 200 also means `syncing` (the Data API is down inside a cycle), so HTTP
// 200 alone never means "Data API up" (docs/test-plans/M3-S2.md, test helpers). Podman's health status is not part of it: on the
// CI runners it stayed "starting" for minutes after `podman restart` although /healthz was ready. That a health timer was lost
// is a hypothesis, not a proven mechanism (CI-M2-S2 r2 C2); the `health-lag` annotation fires on every cycle on the Pi too
// (podman checks every 2 s), so the lag is not specific to the runners. Podman's status is used only to fail fast. No Playwright import; shared by Jest and Playwright like tests/stack/*.
export interface RestartObservation {
	running: boolean;
	// podman's health status: healthy, starting, unhealthy, exited, ...
	health: string;
	// the supervisor's /healthz, undefined when the exec failed or printed nothing
	healthz?: { status: number; state?: string; lastSync?: string };
	// the time of the restart, epoch ms
	startedMs: number;
}

export const restartVerdict = (o: RestartObservation): 'done' | 'wait' | { fail: string } => {
	const ready = o.healthz?.status === 200 && o.healthz.state === 'ready' && o.healthz.lastSync !== undefined && Date.parse(o.healthz.lastSync) > o.startedMs;
	if (ready) return 'done';
	if (!o.running || o.health === 'exited') return { fail: 'the headless container exited after the restart' };
	if (o.health === 'unhealthy') return { fail: 'the headless container is unhealthy after the restart and /healthz is not ready' };
	return 'wait';
};

export interface StartObservation {
	// `compose up -d`'s exit code: undefined while it still runs, null when it was killed by a signal
	composeExit?: number | null;
	running: boolean;
	health: string;
	healthz?: { status: number; state?: string };
}

// A freshly created headless service (CI-M2-S2 G): ready when compose exited 0 and the supervisor's own /healthz says 200
// with the body state "ready" (A6: 200 `syncing` is not ready),
// whatever podman's health status reads (it can stay "starting"; start_period never turns it unhealthy). Failing fast: a
// compose exit other than 0, an exited container, or unhealthy with /healthz not ready.
export const startVerdict = (o: StartObservation): 'done' | 'wait' | { fail: string } => {
	if (o.composeExit !== undefined && o.composeExit !== 0) return { fail: `compose up exited ${o.composeExit === null ? 'by a signal' : o.composeExit}` };
	if (o.composeExit === 0 && o.healthz?.status === 200 && o.healthz.state === 'ready') return 'done';
	if (!o.running) return { fail: 'the headless container exited before /healthz was ready' };
	if (o.health === 'unhealthy') return { fail: 'the headless container is unhealthy and /healthz is not ready' };
	return 'wait';
};

// M1-AC18's self-test (CI-M2-S2 H). `server` and `web` are healthy when podman says so; the headless service when its
// supervisor's own /healthz answers 200, whatever podman's status reads (it can lag at "starting"). This is service health,
// not readiness: since ADR-0003 A6, 200 `syncing` (a cycle) is healthy and 503 `stalled`/`degraded` is not.
export const selfTestHealthy = (service: 'server' | 'web' | 'headless', o: { podmanHealth: string; healthz?: { status: number } }): boolean =>
	service === 'headless' ? o.healthz?.status === 200 : o.podmanHealth === 'healthy';
