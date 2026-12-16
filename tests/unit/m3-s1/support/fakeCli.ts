// A scripted stand-in for the CLI runner (`CliLike`, packages/headless/src/stopTheWorldStrategy.ts) for the M3-AC1 unit
// tests (docs/test-plans/M3-S1.md). Unit layer only: no process is spawned. Every start, exit and signal is recorded with
// the (fake) clock, so the tests can measure backoff delays and shutdown times under Jest's fake timers.
// Its stop() models CliRunner.stop(graceMs): SIGTERM now; if the process ignores SIGTERM, SIGKILL after `graceMs`
// (default 10 000 ms, CliRunner's default). A process the supervisor did not signal ends only as its script says.

export interface FakeExit {
	code: number | null;
	signal: NodeJS.Signals | null;
	output: string[];
	error?: string;
}

export interface FakeProcessHandle {
	pid: number | undefined;
	exited: Promise<FakeExit>;
	isRunning: () => boolean;
	stop: (graceMs?: number) => Promise<FakeExit>;
}

// What a started command does.
//   exit:  ends on its own after `afterMs` (default 0) with `code` (default 0) or `signal` (a crash: a signal nobody sent),
//          printing `output` first. It still reacts to SIGTERM before that.
//   serve: `server start`: runs (and answers the Data API ping) until it is stopped or `crash()` is called.
//   hang:  runs until stopped (for example a long `sync`).
export type Behaviour =
	| { kind: 'exit'; code?: number; signal?: NodeJS.Signals; afterMs?: number; output?: string[] }
	| { kind: 'serve'; ignoreSigterm?: boolean }
	| { kind: 'hang'; ignoreSigterm?: boolean };

export interface CliEvent {
	t: number;
	kind: 'start' | 'exit' | 'signal';
	name: string;
	pid: number;
	code?: number | null;
	signal?: NodeJS.Signals | null;
}

export interface FakeProcess {
	pid: number;
	name: string;
	command: string[];
	input?: string;
	startedAt: number;
	running: boolean;
	behaviour: Behaviour;
	signals: { t: number; signal: NodeJS.Signals }[];
	// Ends the process now as if it crashed (exit code `code`, or killed by `signal`).
	crash: (how?: { code?: number; signal?: NodeJS.Signals }) => void;
}

// The command's name without flags: 'config', 'sync', 'e2ee decrypt', 'server start', 'version'.
export const commandName = (command: string[]): string => command.filter(a => !a.startsWith('-')).join(' ');

export const syncCompleted = ['Synchronisation target: Joplin Server (9)', 'Starting synchronisation...', 'Completed: 16/12/2026 08:00 (6s)'];

// The default script: a healthy CLI (import, sync, decrypt succeed at once; the server serves).
export const healthy = (name: string): Behaviour => {
	if (name === 'server start') return { kind: 'serve' };
	if (name === 'sync') return { kind: 'exit', code: 0, output: syncCompleted };
	return { kind: 'exit', code: 0 };
};

export class FakeCli {
	public events: CliEvent[] = [];
	public processes: FakeProcess[] = [];
	private nextPid_ = 1000;
	private counts_ = new Map<string, number>();
	// script(name, n): the behaviour of the n-th start (1-based) of command `name`.
	public script: (name: string, n: number) => Behaviour;

	public constructor(script: (name: string, n: number) => Behaviour = healthy) {
		this.script = script;
	}

	public starts(name?: string): CliEvent[] {
		return this.events.filter(e => e.kind === 'start' && (name === undefined || e.name === name));
	}

	public running(): FakeProcess[] {
		return this.processes.filter(p => p.running);
	}

	public serving(): boolean {
		return this.processes.some(p => p.running && p.behaviour.kind === 'serve');
	}

	public currentServer(): FakeProcess | undefined {
		return this.processes.find(p => p.running && p.behaviour.kind === 'serve');
	}

	// The Data API ping as the strategy sees it (pingApi seam).
	public readonly pingApi = async (): Promise<{ ok: boolean; detail: string }> => (this.serving() ? { ok: true, detail: 'ok' } : { ok: false, detail: 'ECONNREFUSED' });

	public start(command: string[], input?: string): FakeProcessHandle {
		const name = commandName(command);
		const n = (this.counts_.get(name) ?? 0) + 1;
		this.counts_.set(name, n);
		const behaviour = this.script(name, n);
		const pid = this.nextPid_++;
		let resolveExit: (exit: FakeExit) => void = () => {};
		const exited = new Promise<FakeExit>(resolve => {
			resolveExit = resolve;
		});
		const output: string[] = [];
		const timers: ReturnType<typeof setTimeout>[] = [];
		const proc: FakeProcess = {
			pid, name, command, input, startedAt: Date.now(), running: true, behaviour, signals: [],
			crash: (how = { code: 1 }) => finish(how.signal ? null : (how.code ?? 1), how.signal ?? null),
		};
		const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
			if (!proc.running) return;
			proc.running = false;
			for (const timer of timers) clearTimeout(timer);
			this.events.push({ t: Date.now(), kind: 'exit', name, pid, code, signal });
			resolveExit({ code, signal, output: [...output] });
		};
		this.processes.push(proc);
		this.events.push({ t: Date.now(), kind: 'start', name, pid });
		if (behaviour.kind === 'exit') {
			const end = (): void => {
				output.push(...(behaviour.output ?? []));
				finish(behaviour.signal ? null : (behaviour.code ?? 0), behaviour.signal ?? null);
			};
			// afterMs 0 still ends asynchronously, as a real child does.
			if ((behaviour.afterMs ?? 0) === 0) void Promise.resolve().then(end);
			// eslint-disable-next-line no-restricted-syntax -- not a sleep: the scripted process's own lifetime on Jest's fake clock
			else timers.push(setTimeout(end, behaviour.afterMs));
		}
		const ignoresSigterm = behaviour.kind !== 'exit' && behaviour.ignoreSigterm === true;
		const stop = async (graceMs = 10_000): Promise<FakeExit> => {
			if (!proc.running) return exited;
			proc.signals.push({ t: Date.now(), signal: 'SIGTERM' });
			this.events.push({ t: Date.now(), kind: 'signal', name, pid, signal: 'SIGTERM' });
			if (!ignoresSigterm) {
				void Promise.resolve().then(() => finish(null, 'SIGTERM'));
			} else {
				// eslint-disable-next-line no-restricted-syntax -- not a sleep: CliRunner's SIGKILL grace, modelled on Jest's fake clock
				timers.push(setTimeout(() => {
					proc.signals.push({ t: Date.now(), signal: 'SIGKILL' });
					this.events.push({ t: Date.now(), kind: 'signal', name, pid, signal: 'SIGKILL' });
					finish(null, 'SIGKILL');
				}, graceMs));
			}
			return exited;
		};
		return { pid, exited, isRunning: () => proc.running, stop };
	}
}
